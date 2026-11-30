import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Interval } from '@nestjs/schedule';
import { FindOptionsWhere, In, Repository } from 'typeorm';
import { randomUUID } from 'node:crypto';
import {
  AssistantOperacao,
  AssistantIngestaoStatus,
  AssistantSentimento,
  StatusCandidatura,
} from '@repo/types';
import { AssistantInteracao } from './entities/assistant-interacao.entity';
import { AssistantIngestao } from './entities/assistant-ingestao.entity';
import { AssistantWebhookLog } from './entities/assistant-webhook-log.entity';
import { N8nWebhookClient } from './n8n-webhook.client';
import { N8nConfigCheckService } from './n8n-config-check.service';
import { ChatDto } from './dto/chat.dto';
import { FeedbackDto } from './dto/feedback.dto';
import { Edital } from '../editais/entities/edital.entity';
import { EditalArquivo } from '../editais/entities/edital-arquivo.entity';
import { Candidatura } from '../candidaturas/entities/candidatura.entity';
import { User } from '../user/entities/user.entity';
import { HubService } from '../hub/hub.service';
import { CronogramaEtapa } from '../cronograma/entities/cronograma-etapa.entity';
import { STATUS_FUNIL_ATIVO } from '../candidaturas/candidatura-status.util';
import {
  EtapaVigencia,
  InscricaoVigente,
  montarInscricaoVigente,
} from '../candidaturas/inscricao-vigente.util';

/** Limite de áudio aceito pelo assistente: 25MB em bytes. */
const AUDIO_MAX_BYTES = 26_214_400;

/**
 * Status de candidatura considerados "ativos" para contexto do chat.
 * Definidos em `candidatura-status.util` — antes eram um Set local duplicado
 * (idêntico) ao `STATUS_COORTE_ATIVA` de notificações.
 */
const STATUS_CANDIDATURA_ATIVOS = new Set<StatusCandidatura>(
  STATUS_FUNIL_ATIVO,
);

/** Mensagem genérica usada quando nenhuma FAQ casa com a pergunta. */
const FALLBACK_MENSAGEM =
  'Ainda não tenho essa informação. Fale com a central de atendimento ou consulte o edital oficial.';

/**
 * Intervalo (ms) do flush automático da fila de ingestão RAG e do sync de
 * documentos (páginas, FAQ e cursos) para o mesmo índice.
 */
export const INGESTAO_FLUSH_INTERVAL_MS = 15 * 60 * 1000;

/** Teto de editais enfileirados por chamada de reindexação em lote. */
const REINDEX_EDITAIS_MAX = 200;

/** Prefixo do source_id usado no webhook kb-ingest para dedup/re-index. */
const SOURCE_ID_PREFIX = 'edital-';

/** Normaliza o numero_ano em um source_id estável e seguro para o kb-ingest. */
export function editalSourceId(numeroAno: string): string {
  return (
    SOURCE_ID_PREFIX +
    numeroAno
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
  );
}

/**
 * source_id de um PDF específico do histórico do edital.
 *
 * O documento de metadados usa o `source_id` base (`edital-001-2026`); cada PDF
 * recebe o sufixo `#pdf-<arquivoId>` para que versões antigas (ex.: retificação)
 * coexistam no índice e possam ser filtradas por `pdf_created_at`.
 */
export function editalPdfSourceId(sourceId: string, arquivoId: number): string {
  return `${sourceId}#pdf-${arquivoId}`;
}

/** Payload decodificado do JWT do candidato. */
type JwtPayload = { sub: number | string; email?: string };

/** Resposta bruta do webhook de chat do n8n. */
interface N8nChatResult {
  output: string;
  sources?: unknown[];
  sentiment?: AssistantSentimento;
  audio?: string;
}

/** Resposta normalizada do endpoint POST /assistant/chat. */
export interface ChatResponse {
  resposta: string;
  messageId: number;
  sessionId?: string;
  precisaLogin: boolean;
  sources?: unknown[] | null;
  sentiment?: AssistantSentimento;
  audio?: string | null;
}

/** Resultado do flush da fila de ingestão para o n8n. */
export interface FlushIngestoesResult {
  enviados: number;
  erros: number;
  detalhes: Array<{
    id: number;
    id_edital: number;
    operacao: AssistantOperacao;
    status: AssistantIngestaoStatus;
    erro?: string;
  }>;
}

/**
 * Documento indexável no RAG que não descreve um edital: uma página do app do
 * candidato, uma FAQ do hub ou um curso.
 *
 * O transporte é o mesmo do documento de metadados do edital (JSON para o
 * webhook kb-ingest), mas o texto indexado vai em `content` — é o campo que a
 * branch de JSON cru do workflow lê (`body.content ?? body.data ?? body`).
 */
export interface KbDocumentPayload {
  source_id: string;
  doc_type: 'pagina' | 'faq' | 'curso';
  title: string;
  source_url?: string | null;
  /** sha256 do `content`, gravado nos chunks para detectar desatualização. */
  conteudo_hash: string;
  content: string;
}

/** Documento já presente no índice, com o `conteudo_hash` dos seus chunks. */
export interface KbIndexedDocument {
  source_id: string;
  doc_type: string;
  hash: string | null;
}

/** Mapeia a variável de ambiente para a chave usada em AssistantWebhookLogs. */
const WEBHOOK_LOG_KEY: Record<string, string> = {
  N8N_CHAT_URL: 'chat',
  N8N_KB_INGEST_URL: 'kb-ingest',
  N8N_EMAIL_ENDPOINT: 'email',
  N8N_PPI_ANALYSIS_URL: 'ppi',
};

/** Última chamada registrada para um webhook. */
export interface AssistantWebhookUltimaChamada {
  ok: boolean;
  http_code: number | null;
  duracao_ms: number | null;
  erro: string | null;
  criado_em: Date;
}

/** Estado de um webhook no diagnóstico. */
export interface AssistantWebhookStatus {
  envVar: string;
  configurado: boolean;
  valida: boolean;
  problema: string | null;
  host: string | null;
  ultima_chamada: AssistantWebhookUltimaChamada | null;
}

/** Resposta de GET /assistant/status. */
export interface AssistantStatus {
  credenciais: boolean;
  avisos: string[];
  webhooks: AssistantWebhookStatus[];
}

/**
 * Serviço central do assistente W34 (REQ-7.x).
 *
 * Responsabilidades:
 * - `chat`: orquestra a conversa com o n8n (com contexto opcional do candidato),
 *   com fallback determinístico para as FAQs do hub quando o n8n está indisponível.
 * - `feedback`: registra o thumbs up/down do usuário sobre uma resposta.
 * - `enqueueIngestao` / `flushIngestoes`: fila de sincronização edital → índice RAG.
 * - `requeueIngestoes` / `enqueueReindexEditais`: recuperação do índice pela gestão.
 * - `ingestJsonDocument` / `listIndexedDocs` / `deleteKbChunksBySourceId`:
 *   primitivas do índice reaproveitadas por `AssistantDocumentosService`.
 * - `listAuditoria` / `listIngestoes`: consultas administrativas.
 */
@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);

  /** Flush em andamento, compartilhado por chamadas concorrentes. */
  private flushEmAndamento: Promise<FlushIngestoesResult> | null = null;

  constructor(
    @InjectRepository(AssistantInteracao)
    private readonly interacaoRepo: Repository<AssistantInteracao>,
    @InjectRepository(AssistantIngestao)
    private readonly ingestaoRepo: Repository<AssistantIngestao>,
    @InjectRepository(Edital)
    private readonly editalRepo: Repository<Edital>,
    @InjectRepository(EditalArquivo)
    private readonly editalArquivoRepo: Repository<EditalArquivo>,
    @InjectRepository(CronogramaEtapa)
    private readonly etapaRepo: Repository<CronogramaEtapa>,
    @InjectRepository(Candidatura)
    private readonly candidaturaRepo: Repository<Candidatura>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly hubService: HubService,
    private readonly n8nClient: N8nWebhookClient,
    private readonly configCheck: N8nConfigCheckService,
    @InjectRepository(AssistantWebhookLog)
    private readonly webhookLogRepo: Repository<AssistantWebhookLog>,
  ) {}

  /**
   * Envia a mensagem do usuário ao assistente (n8n) e persiste a auditoria.
   *
   * A autenticação é opcional: quando um bearer token válido é informado, o
   * contexto do candidato (email, cidade e candidaturas ativas) é anexado ao
   * payload enviado ao n8n. Token ausente/inválido → tratado como anônimo.
   *
   * Se o n8n não estiver configurado ou falhar, cai no fallback determinístico
   * de FAQ (HubFaqItem) para nunca deixar o usuário sem resposta.
   */
  async chat(dto: ChatDto, bearerToken?: string | null): Promise<ChatResponse> {
    // 1. Autenticação opcional: extrai contexto do candidato quando possível.
    let email: string | null = null;
    let cidade: string | null = null;
    let candidaturasAtivas: string[] = [];
    let contextoInscricoes: InscricaoVigente[] = [];
    let idUsuario: number | null = null;

    if (bearerToken) {
      try {
        const token = bearerToken.startsWith('Bearer ')
          ? bearerToken.slice(7)
          : bearerToken;
        const payload = this.jwtService.verify<JwtPayload>(token);
        const sub = Number(payload.sub);
        if (Number.isFinite(sub) && sub > 0) {
          const user = await this.userRepo.findOne({
            where: { id: sub },
            relations: { enderecos: true },
          });
          if (user) {
            idUsuario = user.id;
            email = user.email;
            cidade = user.enderecos?.[0]?.cidade ?? null;

            const candidaturas = await this.candidaturaRepo.find({
              where: { id_usuario: sub },
              relations: {
                oferta: { edital: true, curso: true, campus: true },
              },
            });
            // Candidaturas que ainda percorrem o funil (inclui `aprovado`).
            const ativas = candidaturas.filter((c) =>
              STATUS_CANDIDATURA_ATIVOS.has(c.status),
            );
            candidaturasAtivas = ativas.map(
              (c) => c.oferta?.edital?.numero_ano ?? String(c.id_edital),
            );
            contextoInscricoes = await this.montarContextoInscricoes(ativas);
          }
        }
      } catch {
        // Token inválido/expirado → segue como anônimo.
      }
    }

    // 2. Validação do áudio (base64 + limite de 25MB).
    const audio = dto.audio ? this.validateAudio(dto.audio) : undefined;

    // 3. Sessão da conversa: reaproveita o id do cliente ou gera um novo. O
    //    mesmo id vai para o payload do n8n, para a auditoria e para a
    //    resposta — é o que permite ao widget manter o histórico entre
    //    mensagens (sem isso o n8n recebe a requisição sem `sessionId`).
    const sessionId = dto.sessionId ?? randomUUID();

    // 4. Chamada ao n8n (null quando não configurado ou em falha).
    const n8nResult = await this.callN8nChat(
      sessionId,
      dto,
      email,
      cidade,
      candidaturasAtivas,
      contextoInscricoes,
      audio,
    );

    // 5. Resposta final: n8n ou fallback determinístico de FAQ.
    const resposta =
      n8nResult?.output ?? (await this.faqFallback(dto.chatInput));
    const sources = n8nResult?.sources ?? null;
    const sentiment = n8nResult?.sentiment ?? null;
    const respostaAudio = n8nResult?.audio ?? null;

    // 6. Auditoria da interação.
    const saved = await this.interacaoRepo.save(
      this.interacaoRepo.create({
        session_id: sessionId,
        id_usuario: idUsuario,
        page_id: dto.pageId ?? null,
        chat_input: dto.chatInput,
        audio_flag: !!dto.audio,
        resposta_agente: resposta,
        arquivos_usados: sources,
        sentimento: sentiment,
      }),
    );

    return {
      resposta,
      messageId: saved.id,
      sessionId,
      precisaLogin: !email,
      sources,
      sentiment,
      audio: respostaAudio,
    };
  }

  /**
   * Registra o feedback (thumbs up/down) do usuário sobre uma resposta.
   * Lança NotFoundException quando o messageId não existe.
   */
  async feedback(dto: FeedbackDto): Promise<{ ok: true }> {
    const result = await this.interacaoRepo.update(
      { id: Number(dto.messageId) },
      { thumbs: dto.thumbs },
    );
    if (!result.affected) {
      throw new NotFoundException('Interação não encontrada');
    }
    return { ok: true };
  }

  /**
   * Enfileira uma operação de ingestão (insert|update|delete) de um edital
   * para sincronização posterior com o índice RAG do n8n.
   *
   * `sourceId` é o identificador estável usado pelo webhook kb-ingest para
   * dedup/re-index; quando omitido, é derivado do `numero_ano` do edital.
   */
  async enqueueIngestao(
    editalId: number,
    operacao: AssistantOperacao,
    sourceId?: string | null,
  ): Promise<AssistantIngestao> {
    return this.ingestaoRepo.save(
      this.ingestaoRepo.create({
        id_edital: editalId,
        operacao,
        status: 'pendente',
        source_id: sourceId ?? null,
      }),
    );
  }

  /**
   * Enfileira a ingestão RAG sem nunca quebrar a operação de origem: falha na
   * fila é apenas logada (best-effort).
   *
   * Compartilhado por editais, ofertas e cronograma — todos alteram texto que o
   * índice precisa refletir.
   */
  async enqueueIngestaoBestEffort(
    editalId: number,
    operacao: AssistantOperacao,
    sourceId?: string | null,
  ): Promise<void> {
    try {
      await this.enqueueIngestao(editalId, operacao, sourceId);
    } catch (err) {
      this.logger.warn(
        `[assistant] falha ao enfileirar ingestão edital=${editalId} op=${operacao}`,
        err,
      );
    }
  }

  /**
   * Recoloca itens em `erro` na fila, para o próximo flush tentar de novo.
   *
   * É o único caminho de retry: `flushIngestoes` lê apenas `pendente`, então um
   * item marcado `erro` (por exemplo, uma ingestão que falhou enquanto a
   * credencial Postgres do n8n apontava para outro banco) ficaria preso para
   * sempre. Zera também `enviado_em`, que descreve a última tentativa.
   *
   * @param ids quando informado, restringe aos itens indicados.
   */
  async requeueIngestoes(ids?: number[]): Promise<{ requeueados: number }> {
    const where: FindOptionsWhere<AssistantIngestao> = { status: 'erro' };
    if (ids?.length) where.id = In(ids);

    const result = await this.ingestaoRepo.update(where, {
      status: 'pendente',
      erro: null,
      enviado_em: null,
    });
    return { requeueados: result.affected ?? 0 };
  }

  /**
   * Enfileira um `insert` para cada edital, para reconstruir o índice sem
   * passar por cada processo no admin.
   *
   * Editais que já têm item `pendente` são ignorados — evita empilhar a mesma
   * ingestão duas vezes — e o lote é limitado. O trabalho pesado fica para o
   * flush, que roda uma passagem por vez.
   */
  async enqueueReindexEditais(opts?: {
    publicado?: boolean;
    limite?: number;
  }): Promise<{ enfileirados: number; ignorados: number }> {
    const where: FindOptionsWhere<Edital> = {};
    if (opts?.publicado !== undefined) where.publicado = opts.publicado;

    const editais = await this.editalRepo.find({
      where,
      order: { id: 'ASC' },
      take: opts?.limite ?? REINDEX_EDITAIS_MAX,
    });

    const pendentes = await this.ingestaoRepo.find({
      where: { status: 'pendente' },
      select: { id_edital: true },
    });
    const jaNaFila = new Set(pendentes.map((item) => Number(item.id_edital)));

    let enfileirados = 0;
    let ignorados = 0;
    for (const edital of editais) {
      if (jaNaFila.has(Number(edital.id))) {
        ignorados++;
        continue;
      }
      await this.enqueueIngestaoBestEffort(
        edital.id,
        'insert',
        editalSourceId(edital.numero_ano),
      );
      enfileirados++;
    }

    return { enfileirados, ignorados };
  }

  /**
   * Documentos já indexados dos tipos informados, com o `conteudo_hash` dos
   * chunks.
   *
   * `hash` vem `null` nos chunks gravados antes de o workflow carregar esse
   * metadado — o chamador trata `null` como desatualizado. Filtrar por
   * `doc_type` é o que impede o sync de páginas/FAQ/cursos de enxergar (e
   * apagar) os documentos de edital, que têm outro dono.
   */
  async listIndexedDocs(docTypes: string[]): Promise<KbIndexedDocument[]> {
    const rows = (await this.ingestaoRepo.query(
      `SELECT DISTINCT metadata->>'source_id'     AS source_id,
                       metadata->>'doc_type'      AS doc_type,
                       metadata->>'conteudo_hash' AS hash
          FROM public.psi_knowledge_base
         WHERE metadata->>'doc_type' = ANY($1)`,
      [docTypes],
    )) as Array<{
      source_id: string | null;
      doc_type: string | null;
      hash: string | null;
    }>;

    return rows
      .filter(
        (
          row,
        ): row is {
          source_id: string;
          doc_type: string;
          hash: string | null;
        } => Boolean(row.source_id && row.doc_type),
      )
      .map((row) => ({
        source_id: row.source_id,
        doc_type: row.doc_type,
        hash: row.hash,
      }));
  }

  /**
   * Indexa um documento avulso (página, FAQ ou curso) no índice RAG.
   *
   * A dedup é a mesma do caminho de edital: apaga os chunks do `source_id`
   * antes de inserir. Não lança — devolve `null` em sucesso ou a descrição do
   * erro, para o chamador seguir com os demais documentos do lote em vez de
   * abortar a passagem inteira por causa de um documento ruim.
   */
  async ingestJsonDocument(doc: KbDocumentPayload): Promise<string | null> {
    const kbIngestUrl = this.configService
      .get<string>('N8N_KB_INGEST_URL')
      ?.trim();
    if (!kbIngestUrl) return 'N8N_KB_INGEST_URL não configurado';
    if (!this.n8nClient.hasCredentials()) {
      return 'N8N_KB_INGEST_URL sem credenciais Basic Auth';
    }

    try {
      await this.deleteKbChunksBySourceId(doc.source_id);
    } catch (err) {
      return `dedup: ${err instanceof Error ? err.message : String(err)}`;
    }

    const result = await this.postKbIngestJson(
      kbIngestUrl,
      {
        source_id: doc.source_id,
        title: doc.title,
        ...(doc.source_url ? { source_url: doc.source_url } : {}),
        doc_type: doc.doc_type,
        vigente: true,
        conteudo_hash: doc.conteudo_hash,
        content: doc.content,
      },
      doc.source_id,
    );
    return result === true ? null : result;
  }

  /**
   * Descarrega a fila de ingestões pendentes para o n8n.
   *
   * Dois modos, escolhidos por configuração:
   * - **kb-ingest** (quando `N8N_KB_INGEST_URL` está definido): envia o
   *   contrato `{ source_id, title, source_url, data }` para o webhook
   *   kb-ingest. `delete` remove os vetores diretamente do Postgres
   *   (`psi_knowledge_base`) pelo `source_id`.
   * - **legado** (fallback): envia a lista `[{ id, ... }]` para
   *   `N8N_BASE_URL + N8N_INGEST_URL`, com `delete` como `[{ id }]`.
   *
   * Atualiza o status da fila para 'enviado' ou 'erro' conforme o resultado.
   */
  flushIngestoes(): Promise<FlushIngestoesResult> {
    // Uma passagem por vez: o flush automático de 15 minutos e uma chamada
    // manual podem coincidir, e dois flushes concorrentes sobre os mesmos itens
    // `pendente` enviariam os mesmos documentos duas vezes.
    if (!this.flushEmAndamento) {
      this.flushEmAndamento = this.doFlush().finally(() => {
        this.flushEmAndamento = null;
      });
    }
    return this.flushEmAndamento;
  }

  private async doFlush(): Promise<FlushIngestoesResult> {
    const pendentes = await this.ingestaoRepo.find({
      where: { status: 'pendente' },
      order: { id: 'ASC' },
    });

    if (pendentes.length === 0) {
      return { enviados: 0, erros: 0, detalhes: [] };
    }

    const kbIngestUrl = this.configService
      .get<string>('N8N_KB_INGEST_URL')
      ?.trim();
    const baseUrl = this.configService.get<string>('N8N_BASE_URL')?.trim();
    const ingestUrl = this.configService.get<string>('N8N_INGEST_URL')?.trim();

    const useKbIngest = !!kbIngestUrl;

    // Sem configuração do n8n → marca tudo como erro e encerra.
    const configured = useKbIngest
      ? this.n8nClient.hasCredentials()
      : !!baseUrl && !!ingestUrl && this.n8nClient.hasCredentials();
    if (!configured) {
      const detalhes: FlushIngestoesResult['detalhes'] = [];
      for (const item of pendentes) {
        item.status = 'erro';
        item.erro = useKbIngest
          ? 'N8N_KB_INGEST_URL sem credenciais Basic Auth'
          : 'N8N_INGEST_URL não configurado';
        await this.ingestaoRepo.save(item);
        detalhes.push({
          id: item.id,
          id_edital: item.id_edital,
          operacao: item.operacao,
          status: item.status,
          erro: item.erro,
        });
      }
      return { enviados: 0, erros: pendentes.length, detalhes };
    }

    let enviados = 0;
    let erros = 0;
    const detalhes: FlushIngestoesResult['detalhes'] = [];

    for (const item of pendentes) {
      if (useKbIngest) {
        await this.flushKbIngestItem(
          item,
          kbIngestUrl as string,
          (ok, erro) => {
            if (ok) enviados++;
            else erros++;
            detalhes.push({
              id: item.id,
              id_edital: item.id_edital,
              operacao: item.operacao,
              status: item.status,
              erro: erro ?? undefined,
            });
          },
        );
        continue;
      }

      // ── Modo legado (depreciado) ────────────────────────────────────────
      // Mantido apenas como fallback: N8N_KB_INGEST_URL é o contrato atual.
      this.logger.warn(
        '[assistant] N8N_INGEST_URL (contrato legado) em uso — migre para N8N_KB_INGEST_URL',
      );
      const legacyUrl = (baseUrl ?? '') + (ingestUrl ?? '');
      let payload: object[];
      if (item.operacao === 'delete') {
        payload = [{ id: item.id_edital }];
      } else {
        const edital = await this.editalRepo.findOne({
          where: { id: item.id_edital },
        });

        if (!edital) {
          item.status = 'erro';
          item.erro = 'Edital não encontrado';
          await this.ingestaoRepo.save(item);
          erros++;
          detalhes.push({
            id: item.id,
            id_edital: item.id_edital,
            operacao: item.operacao,
            status: item.status,
            erro: item.erro,
          });
          continue;
        }

        payload = [
          {
            id: edital.id,
            numero_ano: edital.numero_ano,
            metodo_selecao: edital.metodo_selecao,
            termos_modo: edital.termos_modo,
            termos_valor: edital.termos_valor,
            link_oficial: edital.link_oficial,
            publicado: edital.publicado,
            inscricoes_abertas: edital.inscricoes_abertas,
          },
        ];
      }

      const result = await this.n8nClient.call({
        webhook: 'ingest-legado',
        url: legacyUrl,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (result.ok) {
        item.status = 'enviado';
        item.enviado_em = new Date();
        item.erro = null;
        enviados++;
      } else {
        item.status = 'erro';
        item.erro = result.erro ?? 'erro desconhecido';
        erros++;
      }

      await this.ingestaoRepo.save(item);
      detalhes.push({
        id: item.id,
        id_edital: item.id_edital,
        operacao: item.operacao,
        status: item.status,
        erro: item.erro ?? undefined,
      });
    }

    return { enviados, erros, detalhes };
  }

  /**
   * Processa um item da fila no modo kb-ingest.
   *
   * - `delete`: remove os vetores diretamente do Postgres pelo `source_id`
   *   (o edital pode já ter sido apagado, então o `source_id` é resolvido a
   *   partir da fila ou, em último caso, do `numero_ano` do edital). Remove
   *   também os vetores de cada PDF (`<source_id>#pdf-<arquivoId>`).
   * - `insert`/`update`: remove primeiro os chunks antigos do `source_id`
   *   (dedup no backend — o insert do PGVector não deduplica) e então envia
   *   **um documento de metadados** (JSON) e **um multipart por PDF do
   *   histórico** do edital. Cada PDF recebe
   *   `source_id = <base>#pdf-<arquivoId>` e os campos `edital_id`,
   *   `numero_ano`, `pdf_id`, `pdf_created_at` e `vigente`, permitindo filtrar
   *   o índice por edital e por data de publicação (ex.: fases do cronograma).
   *   Esses mesmos campos são gravados nos metadados de cada chunk pelo
   *   workflow (`n8n/examples/kb-ingest.workflow.json`) e indexados por
   *   `database/25_w34_kb_metadata_indexes.sql`.
   */
  private async flushKbIngestItem(
    item: AssistantIngestao,
    kbIngestUrl: string,
    onDone: (ok: boolean, erro?: string) => void,
  ): Promise<void> {
    if (item.operacao === 'delete') {
      const sourceId = await this.resolveSourceId(item);
      if (!sourceId) {
        item.status = 'erro';
        item.erro = 'source_id não resolvido para delete';
        await this.ingestaoRepo.save(item);
        onDone(false, item.erro);
        return;
      }

      try {
        // Remove o documento de metadados e todos os PDFs do histórico.
        await this.deleteKbChunksBySourceId(sourceId);
        item.status = 'enviado';
        item.enviado_em = new Date();
        item.erro = null;
        await this.ingestaoRepo.save(item);
        onDone(true);
      } catch (err) {
        item.status = 'erro';
        item.erro = err instanceof Error ? err.message : String(err);
        await this.ingestaoRepo.save(item);
        onDone(false, item.erro);
      }
      return;
    }

    // `ofertas.curso` e `ofertas.campus` são carregados porque o documento de
    // metadados indexa vagas, turno e campus — nenhuma dessas colunas existe em
    // `Editais`; o caminho é a relação.
    const edital = await this.editalRepo.findOne({
      where: { id: item.id_edital },
      relations: { ofertas: { curso: true, campus: true } },
    });
    if (!edital) {
      item.status = 'erro';
      item.erro = 'Edital não encontrado';
      await this.ingestaoRepo.save(item);
      onDone(false, item.erro);
      return;
    }

    const sourceId = item.source_id ?? editalSourceId(edital.numero_ano);

    // Cronograma do edital (tabela "CronogramaEtapas") — indexado junto do
    // documento de metadados para responder "quando é a matrícula?".
    const etapas = await this.etapaRepo.find({
      where: { id_edital: edital.id },
      order: { ordem: 'ASC', id: 'ASC' },
    });
    const sourceUrl =
      edital.link_oficial ??
      (edital.termos_modo === 'URL' ? edital.termos_valor : null);

    // Dedup: remove os chunks anteriores deste `source_id` antes de reindexar.
    // O insert do PGVector não deduplica, então sem isso cada reindexação
    // duplicaria todos os chunks. É pré-condição: se falhar, aborta o item sem
    // enviar nada, para não gravar por cima de um índice sujo.
    try {
      await this.deleteKbChunksBySourceId(sourceId);
    } catch (err) {
      item.status = 'erro';
      item.erro = `dedup: ${err instanceof Error ? err.message : String(err)}`;
      await this.ingestaoRepo.save(item);
      onDone(false, item.erro);
      return;
    }

    // Histórico completo de PDFs (mais antigo primeiro) → cada versão é
    // indexada separadamente e identificada pela data de upload.
    const arquivos = await this.editalArquivoRepo
      .createQueryBuilder('a')
      .addSelect('a.arquivo')
      .where('a.id_edital = :id', { id: edital.id })
      .orderBy('a.criado_em', 'ASC')
      .addOrderBy('a.id', 'ASC')
      .getMany();

    const falhas: string[] = [];

    // 1. Documento de metadados (flags, termos, link) — responde perguntas
    //    como "as inscrições estão abertas?" sem depender do texto do PDF.
    const metaOk = await this.postKbIngestJson(
      kbIngestUrl,
      {
        source_id: sourceId,
        title: edital.numero_ano,
        source_url: sourceUrl,
        // Identificadores que o workflow grava nos metadados dos chunks: sem
        // eles o índice não responde "tudo deste processo" nem filtra por
        // versão, mesmo com os índices de 25_w34_kb_metadata_indexes.sql.
        // `doc_type`/`vigente` descrevem o próprio documento: ele é reescrito a
        // partir da linha atual de `Editais`, então é sempre a versão vigente.
        doc_type: 'metadata',
        edital_id: edital.id,
        numero_ano: edital.numero_ano,
        vigente: true,
        data: {
          id: edital.id,
          numero_ano: edital.numero_ano,
          metodo_selecao: edital.metodo_selecao,
          termos_modo: edital.termos_modo,
          termos_valor: edital.termos_valor,
          link_oficial: edital.link_oficial,
          publicado: edital.publicado,
          inscricoes_abertas: edital.inscricoes_abertas,
          // Vagas, turno e campus vêm das ofertas: sem eles o índice não
          // responde "quantas vagas para Culinária no 002/2026?".
          ofertas: (edital.ofertas ?? []).map((oferta) => ({
            curso: oferta.curso?.nome ?? null,
            eixo_tecnologico: oferta.curso?.eixo_tecnologico ?? null,
            area_conhecimento: oferta.curso?.area_conhecimento ?? null,
            requisito_escolaridade:
              oferta.curso?.requisito_escolaridade ?? null,
            campus: oferta.campus?.nome ?? null,
            turno: oferta.turno,
            vagas_totais: oferta.vagas_totais,
          })),
          // Mesmo papel: o cronograma responde "quando é a matrícula?".
          cronograma: etapas.map((etapa) => ({
            tipo: etapa.tipo,
            nome_exibido: etapa.nome_exibido,
            data_inicio: etapa.data_inicio,
            data_fim: etapa.data_fim,
            descricao: etapa.descricao ?? null,
          })),
        },
      },
      'metadados',
    );
    if (metaOk !== true) falhas.push(metaOk);

    // 2. Um multipart por PDF do histórico.
    const vigenteId = arquivos.length ? arquivos[arquivos.length - 1].id : null;
    for (const arquivo of arquivos) {
      if (!arquivo.arquivo) continue;
      const pdfSourceId = editalPdfSourceId(sourceId, arquivo.id);
      const erro = await this.postKbIngestPdf(
        kbIngestUrl,
        {
          sourceId: pdfSourceId,
          title: edital.numero_ano,
          sourceUrl,
          editalId: edital.id,
          numeroAno: edital.numero_ano,
          pdfId: arquivo.id,
          pdfCreatedAt: arquivo.criado_em,
          vigente: arquivo.id === vigenteId,
          buffer: arquivo.arquivo,
        },
        `pdf ${arquivo.id}`,
      );
      if (erro !== true) falhas.push(erro);
    }

    if (falhas.length === 0) {
      item.status = 'enviado';
      item.enviado_em = new Date();
      item.erro = null;
      await this.ingestaoRepo.save(item);
      onDone(true);
      return;
    }

    item.status = 'erro';
    item.erro = falhas.join('; ');
    await this.ingestaoRepo.save(item);
    onDone(false, item.erro);
  }

  /**
   * Envia o payload JSON de metadados ao kb-ingest.
   * Retorna `true` em sucesso ou a descrição do erro.
   */
  private async postKbIngestJson(
    kbIngestUrl: string,
    payload: object,
    rotulo: string,
  ): Promise<true | string> {
    const result = await this.n8nClient.call({
      webhook: 'kb-ingest',
      url: kbIngestUrl,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return result.ok ? true : `${rotulo}: ${result.erro}`;
  }

  /**
   * Envia um PDF do histórico ao kb-ingest como multipart.
   * Retorna `true` em sucesso ou a descrição do erro.
   */
  private async postKbIngestPdf(
    kbIngestUrl: string,
    pdf: {
      sourceId: string;
      title: string;
      sourceUrl: string | null;
      editalId: number;
      numeroAno: string;
      pdfId: number;
      pdfCreatedAt: Date;
      vigente: boolean;
      buffer: Buffer;
    },
    rotulo: string,
  ): Promise<true | string> {
    const form = new FormData();
    form.append('source_id', pdf.sourceId);
    form.append('title', pdf.title);
    if (pdf.sourceUrl) form.append('source_url', pdf.sourceUrl);
    form.append('edital_id', String(pdf.editalId));
    form.append('numero_ano', pdf.numeroAno);
    form.append('doc_type', 'pdf');
    form.append('pdf_id', String(pdf.pdfId));
    form.append('pdf_created_at', new Date(pdf.pdfCreatedAt).toISOString());
    form.append('vigente', String(pdf.vigente));
    // Copia para um Uint8Array próprio: `Buffer` pode apontar para um
    // ArrayBuffer compartilhado, que não é um BlobPart válido.
    const bytes = new Uint8Array(pdf.buffer.byteLength);
    bytes.set(pdf.buffer);
    form.append(
      'file',
      new Blob([bytes], { type: 'application/pdf' }),
      `${pdf.sourceId}.pdf`,
    );

    const result = await this.n8nClient.call({
      webhook: 'kb-ingest',
      url: kbIngestUrl,
      body: form,
    });
    return result.ok ? true : `${rotulo}: ${result.erro}`;
  }

  /**
   * Remove do índice todos os chunks de um `source_id`: o documento base e cada
   * PDF do histórico (`<source_id>#pdf-<id>`).
   *
   * É a única rotina de dedup do RAG — o n8n apenas embeda e insere. Lança em
   * falha para que o chamador decida abortar o item; o sync de documentos
   * (`AssistantDocumentosService`) também a usa, para remover órfãos.
   */
  async deleteKbChunksBySourceId(sourceId: string): Promise<void> {
    await this.ingestaoRepo.query(
      `DELETE FROM public.psi_knowledge_base
        WHERE metadata->>'source_id' = $1
           OR metadata->>'source_id' LIKE $1 || '#pdf-%'`,
      [sourceId],
    );
  }

  /**
   * Resolve o `source_id` de um item da fila: usa o valor armazenado na fila
   * ou, se ausente, deriva do `numero_ano` do edital (quando ainda existe).
   */
  private async resolveSourceId(
    item: AssistantIngestao,
  ): Promise<string | null> {
    if (item.source_id) {
      return item.source_id;
    }
    const edital = await this.editalRepo.findOne({
      where: { id: item.id_edital },
    });
    return edital ? editalSourceId(edital.numero_ano) : null;
  }

  /**
   * Flush automático da fila de ingestão RAG a cada 15 minutos.
   * Best-effort: falhas são logadas e a fila permanece para a próxima rodada.
   */
  @Interval(INGESTAO_FLUSH_INTERVAL_MS)
  async autoFlushIngestoes(): Promise<void> {
    try {
      const result = await this.flushIngestoes();
      if (result.enviados > 0 || result.erros > 0) {
        this.logger.log(
          `[assistant] flush automático RAG: ${result.enviados} enviados, ${result.erros} erros`,
        );
      }
    } catch (err) {
      this.logger.warn('[assistant] falha no flush automático RAG', err);
    }
  }

  /** Auditoria das interações de chat (admin) — últimas 200. */
  async listAuditoria(): Promise<AssistantInteracao[]> {
    return this.interacaoRepo.find({ order: { id: 'DESC' }, take: 200 });
  }

  /** Fila de ingestões (admin) — últimas 200. */
  async listIngestoes(): Promise<AssistantIngestao[]> {
    return this.ingestaoRepo.find({ order: { id: 'DESC' }, take: 200 });
  }

  /**
   * Diagnóstico dos webhooks n8n (admin).
   *
   * Combina a configuração atual (URLs + credenciais) com a última chamada
   * registrada em `AssistantWebhookLogs`. Não faz chamadas de rede.
   */
  async status(): Promise<AssistantStatus> {
    const diag = this.configCheck.diagnostics();

    const ultimas = await this.webhookLogRepo
      .createQueryBuilder('l')
      .distinctOn(['l.webhook'])
      .orderBy('l.webhook', 'ASC')
      .addOrderBy('l.criado_em', 'DESC')
      .getMany();

    const porWebhook = new Map(ultimas.map((l) => [l.webhook, l]));

    return {
      credenciais: diag.credenciais,
      avisos: diag.avisos,
      webhooks: diag.webhooks.map((w) => {
        const chave = WEBHOOK_LOG_KEY[w.envVar];
        const ultima = chave ? porWebhook.get(chave) : undefined;
        return {
          envVar: w.envVar,
          configurado: Boolean(w.url),
          valida: w.valida,
          problema: w.problema ?? null,
          host: w.url ? this.safeHost(w.url) : null,
          ultima_chamada: ultima
            ? {
                ok: ultima.ok,
                http_code: ultima.http_code ?? null,
                duracao_ms: ultima.duracao_ms ?? null,
                erro: ultima.erro ?? null,
                criado_em: ultima.criado_em,
              }
            : null,
        };
      }),
    };
  }

  /** Extrai apenas o host da URL (nunca expõe path nem credenciais). */
  private safeHost(url: string): string | null {
    try {
      return new URL(url).host;
    } catch {
      return null;
    }
  }

  /**
   * Valida o áudio base64: formato válido e tamanho ≤ 25MB.
   * Retorna o base64 normalizado (sem espaços) para envio ao n8n.
   */
  private validateAudio(audio: string): string {
    const cleaned = audio.replace(/\s+/g, '');
    if (
      cleaned.length === 0 ||
      cleaned.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)
    ) {
      throw new BadRequestException('Áudio inválido: não é base64 válido');
    }
    try {
      const buffer = Buffer.from(cleaned, 'base64');
      if (buffer.length > AUDIO_MAX_BYTES) {
        throw new BadRequestException(
          'Áudio excede o limite de 25MB (26.214.400 bytes)',
        );
      }
      return cleaned;
    } catch (err) {
      if (err instanceof BadRequestException) {
        throw err;
      }
      throw new BadRequestException('Áudio inválido: não é base64 válido');
    }
  }

  /**
   * Chama o webhook de chat do n8n com o contexto do candidato.
   * Retorna null quando a URL não está configurada, a requisição falha,
   * dá timeout ou a resposta não é ok (→ fallback de FAQ).
   *
   * `sessionId` é sempre enviado (o serviço gera um quando o cliente não
   * informa), pois o workflow do n8n depende dele para manter a conversa.
   */
  private async callN8nChat(
    sessionId: string,
    dto: ChatDto,
    email: string | null,
    cidade: string | null,
    candidaturasAtivas: string[],
    contextoInscricoes: InscricaoVigente[],
    audio?: string,
  ): Promise<N8nChatResult | null> {
    const chatUrl = this.configService.get<string>('N8N_CHAT_URL')?.trim();
    if (!chatUrl) {
      return null;
    }

    const result = await this.n8nClient.call({
      webhook: 'chat',
      url: chatUrl,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        pageId: dto.pageId,
        chatInput: dto.chatInput,
        audio,
        email,
        cidade,
        candidaturasAtivas,
        contextoInscricoes,
      }),
    });

    if (!result.ok) {
      return null;
    }
    return (result.json ?? null) as N8nChatResult | null;
  }

  /**
   * Fatos canônicos das inscrições vigentes, para o payload do n8n.
   *
   * Monta o mesmo read model de `GET /me/inscricoes/vigentes` — via a mesma
   * util pura —, mas **sem** o checklist de documentos: `DocumentosService` vive
   * em `DocumentosModule`, e importá-lo aqui fecharia um ciclo de módulos
   * (Assistant → Candidaturas → Documentos → Cronograma → Assistant). O
   * candidato consulta os pendentes pelo endpoint; para o agente vão status e
   * janelas do cronograma.
   *
   * Nada aqui pode ir para o índice RAG: a busca é global (topK sem filtro de
   * usuário), então dado pessoal só trafega por requisição.
   */
  private async montarContextoInscricoes(
    candidaturas: Candidatura[],
  ): Promise<InscricaoVigente[]> {
    const etapasCache = new Map<number, EtapaVigencia[]>();
    const contexto: InscricaoVigente[] = [];
    for (const candidatura of candidaturas) {
      let etapas = etapasCache.get(candidatura.id_edital);
      if (!etapas) {
        etapas = await this.etapaRepo.find({
          where: { id_edital: candidatura.id_edital },
          order: { ordem: 'ASC', id: 'ASC' },
        });
        etapasCache.set(candidatura.id_edital, etapas);
      }
      contexto.push(
        montarInscricaoVigente({ candidatura, etapas, checklist: null }),
      );
    }
    return contexto;
  }

  /**
   * Fallback determinístico: casa a pergunta do usuário com as FAQs ativas do
   * hub (match simples por `includes`). Sem match → mensagem genérica.
   */
  private async faqFallback(chatInput: string): Promise<string> {
    const hub = await this.hubService.getPublic();
    const input = chatInput.toLowerCase();
    const match = hub.faqs.find((faq) =>
      input.includes(faq.pergunta.toLowerCase()),
    );
    return match?.resposta ?? FALLBACK_MENSAGEM;
  }
}
