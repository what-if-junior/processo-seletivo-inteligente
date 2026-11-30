import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Curso } from '../cursos/entities/curso.entity';
import { HubFaqItem } from '../hub/entities/hub-faq-item.entity';
import { HubService } from '../hub/hub.service';
import {
  AssistantService,
  INGESTAO_FLUSH_INTERVAL_MS,
  type KbDocumentPayload,
} from './assistant.service';
import { conteudoHash } from './conteudo-hash.util';
import { AssistantPagina } from './entities/assistant-pagina.entity';

/**
 * Tipos de documento que este serviço mantém no índice.
 *
 * A lista é o limite de atuação dele: `metadata` e `pdf` pertencem ao caminho de
 * edital (`AssistantService.flushIngestoes`), e varrer esses tipos daqui
 * separaria o documento de metadados de um processo dos chunks dos seus PDFs.
 */
export const DOCUMENTOS_DOC_TYPES = ['pagina', 'faq', 'curso'] as const;

/** O que aconteceu com um documento em uma passagem de sincronização. */
export type SyncDocumentoAcao = 'indexado' | 'orfao' | 'erro';

export interface SyncDocumentosDetalhe {
  source_id: string;
  doc_type: string;
  acao: SyncDocumentoAcao;
  erro?: string;
}

export interface SyncDocumentosResult {
  indexados: number;
  orfaos: number;
  erros: number;
  detalhes: SyncDocumentosDetalhe[];
}

/**
 * Documento de ajuda do app do candidato.
 *
 * `content` é o que o agente lê, e o `conteudo_hash` é o hash desse mesmo
 * texto — hashear o envelope da requisição (que carrega `source_url` e outros
 * campos voláteis) faria o documento parecer desatualizado sem que uma palavra
 * tivesse mudado.
 */
function paginaPayload(pagina: AssistantPagina): KbDocumentPayload {
  const content = `${pagina.titulo}\n\n${pagina.conteudo}`;
  return {
    source_id: `pagina-${pagina.slug}`,
    doc_type: 'pagina',
    title: pagina.titulo,
    source_url: pagina.rota,
    conteudo_hash: conteudoHash(content),
    content,
  };
}

/** FAQ do hub. A pergunta entra no texto: é o que o candidato digita. */
function faqPayload(faq: HubFaqItem): KbDocumentPayload {
  const content = `${faq.pergunta}\n\n${faq.resposta}`;
  return {
    source_id: `faq-${faq.id}`,
    doc_type: 'faq',
    title: faq.pergunta,
    source_url: '/',
    conteudo_hash: conteudoHash(content),
    content,
  };
}

/**
 * Curso, montado a partir das tabelas — nunca de texto fixo.
 *
 * Vagas, turno, campus e "inscrições abertas" mudam pelo admin; renderizá-los a
 * cada passagem é o que mantém a resposta do agente verdadeira sem nenhum
 * gatilho no módulo de cursos. Só ofertas de editais publicados entram.
 */
function cursoPayload(curso: Curso): KbDocumentPayload {
  const linhas = [`Curso: ${curso.nome}`];
  if (curso.eixo_tecnologico) {
    linhas.push(`Eixo tecnológico: ${curso.eixo_tecnologico}`);
  }
  if (curso.area_conhecimento) {
    linhas.push(`Área de conhecimento: ${curso.area_conhecimento}`);
  }
  if (curso.requisito_escolaridade) {
    linhas.push(`Requisito de escolaridade: ${curso.requisito_escolaridade}`);
  }

  const ofertas = (curso.ofertas ?? []).filter(
    (oferta) => oferta.edital?.publicado === true,
  );

  if (ofertas.length === 0) {
    linhas.push(
      'Este curso não está sendo ofertado em nenhum processo seletivo publicado no momento.',
    );
  } else {
    linhas.push('Processos seletivos que ofertam este curso:');
    for (const oferta of ofertas) {
      const partes = [
        `processo ${oferta.edital?.numero_ano ?? oferta.id_edital}`,
        oferta.campus?.nome ? `campus ${oferta.campus.nome}` : null,
        oferta.turno ? `turno ${String(oferta.turno).toLowerCase()}` : null,
        `${oferta.vagas_totais} vagas`,
        oferta.edital?.inscricoes_abertas
          ? 'inscrições abertas'
          : 'inscrições encerradas',
      ].filter((parte): parte is string => Boolean(parte));
      linhas.push(`- ${partes.join(', ')}.`);
    }
  }

  const content = linhas.join('\n');
  return {
    source_id: `curso-${curso.id}`,
    doc_type: 'curso',
    title: curso.nome,
    source_url: '/',
    conteudo_hash: conteudoHash(content),
    content,
  };
}

/**
 * Mantém o índice RAG em dia com o conteúdo que **não** é edital: as telas do
 * app do candidato (`AssistantPaginas`), a FAQ do hub (`HubFaqItens`, via
 * `HubService`) e os cursos (`Cursos` + ofertas publicadas).
 *
 * Estratégia: o índice é a fonte de verdade do que já foi indexado. A cada
 * passagem o serviço monta o conjunto desejado de documentos, compara o
 * `conteudo_hash` de cada um com o hash gravado nos chunks e envia só o que
 * mudou; em seguida remove os documentos indexados que não existem mais. Não há
 * tabela de controle — o próprio vetor registra o que foi indexado, e um envio
 * que falha some do índice (a dedup apaga antes de inserir), então a próxima
 * passagem tenta de novo.
 */
@Injectable()
export class AssistantDocumentosService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AssistantDocumentosService.name);

  /**
   * Fila de passagens: `syncDocumentos` encadeia no final dela, então o tick de
   * 15 minutos e uma chamada manual nunca rodam ao mesmo tempo.
   *
   * É um lock **de processo**. A aplicação roda em uma instância só; se um dia
   * houver réplicas, este ponto precisa de um lock no banco (advisory lock) ou
   * de uma tabela de controle com status, senão duas passagens concorrentes
   * podem deixar chunks duplicados com o mesmo `conteudo_hash` — que a detecção
   * por hash passaria a considerar atualizados.
   */
  private fila: Promise<unknown> = Promise.resolve();

  /** Evita repetir o aviso de tabela ausente a cada ciclo. */
  private indisponivelAvisado = false;

  constructor(
    @InjectRepository(AssistantPagina)
    private readonly paginaRepo: Repository<AssistantPagina>,
    @InjectRepository(Curso)
    private readonly cursoRepo: Repository<Curso>,
    private readonly hubService: HubService,
    private readonly assistantService: AssistantService,
  ) {}

  /**
   * Sincroniza páginas, FAQ e cursos com o índice.
   *
   * @param force reenvia todos os documentos, mesmo com o hash em dia — útil
   *   depois de trocar o modelo de embeddings.
   */
  syncDocumentos(
    opts: { force?: boolean } = {},
  ): Promise<SyncDocumentosResult> {
    const proxima = this.fila.then(
      () => this.runSync(opts),
      () => this.runSync(opts),
    );
    this.fila = proxima.catch(() => undefined);
    return proxima;
  }

  /**
   * Popula o índice no boot, para que aplicar a migration já baste.
   *
   * Best-effort e silencioso depois do primeiro aviso: em um ambiente onde a
   * migration 27 ainda não foi aplicada, `AssistantPaginas` não existe e o erro
   * se repetiria a cada boot e a cada ciclo.
   */
  async onApplicationBootstrap(): Promise<void> {
    await this.syncBestEffort('boot');
  }

  /** Mesma passagem, a cada 15 minutos (pega edições de FAQ feitas no admin). */
  @Interval(INGESTAO_FLUSH_INTERVAL_MS)
  async autoSyncDocumentos(): Promise<void> {
    await this.syncBestEffort('intervalo');
  }

  private async syncBestEffort(origem: string): Promise<void> {
    try {
      const result = await this.syncDocumentos();
      this.indisponivelAvisado = false;
      if (result.indexados > 0 || result.orfaos > 0 || result.erros > 0) {
        this.logger.log(
          `[assistant] sync de documentos (${origem}): ${result.indexados} indexados, ` +
            `${result.orfaos} órfãos removidos, ${result.erros} erros`,
        );
      }
    } catch (err) {
      if (this.indisponivelAvisado) return;
      this.indisponivelAvisado = true;
      this.logger.warn(
        '[assistant] sync de documentos indisponível — migration 27 ' +
          '(tabela "AssistantPaginas") ainda não aplicada?',
        err,
      );
    }
  }

  private async runSync({
    force = false,
  }: {
    force?: boolean;
  }): Promise<SyncDocumentosResult> {
    const desejados = await this.buildDesejados();
    const indexados = await this.assistantService.listIndexedDocs([
      ...DOCUMENTOS_DOC_TYPES,
    ]);
    const porSourceId = new Map(indexados.map((doc) => [doc.source_id, doc]));

    const detalhes: SyncDocumentosDetalhe[] = [];
    let indexadosCount = 0;
    let orfaos = 0;
    let erros = 0;

    for (const doc of desejados) {
      const atual = porSourceId.get(doc.source_id);
      if (!force && atual?.hash === doc.conteudo_hash) {
        porSourceId.delete(doc.source_id);
        continue;
      }

      const erro = await this.assistantService.ingestJsonDocument(doc);
      if (erro) {
        erros++;
        detalhes.push({
          source_id: doc.source_id,
          doc_type: doc.doc_type,
          acao: 'erro',
          erro,
        });
        continue;
      }
      indexadosCount++;
      detalhes.push({
        source_id: doc.source_id,
        doc_type: doc.doc_type,
        acao: 'indexado',
      });
      porSourceId.delete(doc.source_id);
    }

    // O que sobrou no mapa é documento indexado que não existe mais (FAQ
    // apagada ou desativada, página removida, curso excluído).
    for (const orfao of porSourceId.values()) {
      try {
        await this.assistantService.deleteKbChunksBySourceId(orfao.source_id);
        orfaos++;
        detalhes.push({
          source_id: orfao.source_id,
          doc_type: orfao.doc_type,
          acao: 'orfao',
        });
      } catch (err) {
        erros++;
        detalhes.push({
          source_id: orfao.source_id,
          doc_type: orfao.doc_type,
          acao: 'erro',
          erro: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { indexados: indexadosCount, orfaos, erros, detalhes };
  }

  private async buildDesejados(): Promise<KbDocumentPayload[]> {
    const [paginas, hub, cursos] = await Promise.all([
      this.paginaRepo.find({
        where: { ativo: true },
        order: { ordem: 'ASC', slug: 'ASC' },
      }),
      // getPublic() já filtra `ativo: true` — a mesma regra do app.
      this.hubService.getPublic(),
      this.cursoRepo.find({
        relations: { ofertas: { edital: true, campus: true } },
        order: { id: 'ASC' },
      }),
    ]);

    return [
      ...paginas.map(paginaPayload),
      ...hub.faqs.map(faqPayload),
      ...cursos.map(cursoPayload),
    ];
  }
}
