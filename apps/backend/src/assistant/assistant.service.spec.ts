import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import {
  AssistantOperacao,
  StatusCandidatura,
  TermosModo,
  MetodoSelecao,
  TipoEtapaCronograma,
  EtapaStatusOverride,
} from '@repo/types';
import { AssistantService } from './assistant.service';
import { AssistantInteracao } from './entities/assistant-interacao.entity';
import { AssistantIngestao } from './entities/assistant-ingestao.entity';
import { AssistantWebhookLog } from './entities/assistant-webhook-log.entity';
import { N8nWebhookClient } from './n8n-webhook.client';
import { N8nConfigCheckService } from './n8n-config-check.service';
import { Edital } from '../editais/entities/edital.entity';
import { EditalArquivo } from '../editais/entities/edital-arquivo.entity';
import { Candidatura } from '../candidaturas/entities/candidatura.entity';
import { CronogramaEtapa } from '../cronograma/entities/cronograma-etapa.entity';
import { User } from '../user/entities/user.entity';
import { HubService } from '../hub/hub.service';

const N8N_VARS = ['N8N_BASE_URL', 'N8N_CHAT_URL', 'N8N_USER', 'N8N_PASSWORD'];

/** Formato do UUID v4 gerado por `randomUUID`. */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function makeOkResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('AssistantService', () => {
  let service: AssistantService;

  const interacaoRepo = {
    create: jest.fn((x) => x),
    save: jest.fn(async (x) => ({ id: 7, ...(x ?? {}) })),
    update: jest.fn(),
    find: jest.fn(),
  };

  const ingestaoRepo = {
    create: jest.fn((x) => x),
    save: jest.fn(async (x) => ({ id: 1, ...x })),
    find: jest.fn(),
    update: jest.fn(),
    query: jest.fn(),
  };

  const editalRepo = {
    findOne: jest.fn(),
    find: jest.fn(),
  };

  const etapaRepo = {
    // O TypeORM devolve sempre um array; sem default o `map` do cronograma
    // quebraria nos testes que não exercitam o cronograma.
    find: jest.fn().mockResolvedValue([]),
  };

  const editalArquivoQb = {
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    getOne: jest.fn(),
    getMany: jest.fn(),
  };

  const editalArquivoRepo = {
    createQueryBuilder: jest.fn(() => editalArquivoQb),
  };

  const candidaturaRepo = {
    find: jest.fn(),
  };

  const userRepo = {
    findOne: jest.fn(),
  };

  const jwtService = {
    verify: jest.fn(),
  };

  const configService = {
    get: jest.fn(),
  };

  const hubService = {
    getPublic: jest.fn(),
  };

  const webhookLogRepo = {
    create: jest.fn((x) => x),
    save: jest.fn(async (x) => ({ id: 1, ...x })),
    createQueryBuilder: jest.fn(),
  };

  const fullEdital = {
    id: 10,
    numero_ano: '001/2026',
    metodo_selecao: MetodoSelecao.ALEATORIO,
    merito_tipo: null,
    is_simplificado: false,
    fallback_ac_para_rv: false,
    termos_modo: TermosModo.URL,
    termos_valor: 'https://example.com/termos.pdf',
    link_oficial: 'https://example.com/edital.pdf',
    publicado: true,
    inscricoes_abertas: true,
  };

  let fetchSpy: jest.SpyInstance;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AssistantService,
        {
          provide: getRepositoryToken(AssistantInteracao),
          useValue: interacaoRepo,
        },
        {
          provide: getRepositoryToken(AssistantIngestao),
          useValue: ingestaoRepo,
        },
        { provide: getRepositoryToken(Edital), useValue: editalRepo },
        {
          provide: getRepositoryToken(EditalArquivo),
          useValue: editalArquivoRepo,
        },
        { provide: getRepositoryToken(Candidatura), useValue: candidaturaRepo },
        { provide: getRepositoryToken(User), useValue: userRepo },
        { provide: getRepositoryToken(CronogramaEtapa), useValue: etapaRepo },
        { provide: JwtService, useValue: jwtService },
        { provide: ConfigService, useValue: configService },
        { provide: HubService, useValue: hubService },
        {
          provide: getRepositoryToken(AssistantWebhookLog),
          useValue: webhookLogRepo,
        },
        N8nWebhookClient,
        N8nConfigCheckService,
      ],
    }).compile();

    service = module.get(AssistantService);
    fetchSpy = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  function mockN8nConfig() {
    const url = 'http://n8n.local';
    configService.get.mockImplementation((key: string) => {
      const map: Record<string, string | null> = {
        N8N_CHAT_URL: `${url}/webhook/chat`,
        N8N_USER: 'n8n-user',
        N8N_PASSWORD: 'n8n-pass',
        // Contrato legado (depreciado) — ainda usa base + path.
        N8N_BASE_URL: url,
        N8N_INGEST_URL: '/webhook/ingest',
        N8N_KB_INGEST_URL: null,
      };
      return map[key] ?? null;
    });
    return url;
  }

  describe('chat', () => {
    it('#1 anonymous: calls n8n, precisaLogin true, audit row without user', async () => {
      mockN8nConfig();
      fetchSpy.mockResolvedValue(
        makeOkResponse({
          output: 'resposta',
          sources: [],
          sentiment: 'positivo',
        }),
      );

      const res = await service.chat(
        { chatInput: 'oi', sessionId: 's1' },
        null,
      );

      expect(res).toEqual({
        resposta: 'resposta',
        messageId: 7,
        sessionId: 's1',
        precisaLogin: true,
        sources: [],
        sentiment: 'positivo',
        audio: null,
      });
      expect(fetchSpy).toHaveBeenCalledWith(
        'http://n8n.local/webhook/chat',
        expect.objectContaining({
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization:
              'Basic ' + Buffer.from('n8n-user:n8n-pass').toString('base64'),
          },
          body: JSON.stringify({
            sessionId: 's1',
            chatInput: 'oi',
            email: null,
            cidade: null,
            candidaturasAtivas: [],
            contextoInscricoes: [],
          }),
        }),
      );
      expect(interacaoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          session_id: 's1',
          id_usuario: null,
          chat_input: 'oi',
          audio_flag: false,
          resposta_agente: 'resposta',
        }),
      );
    });

    it('#2 authenticated: sends email/cidade/candidaturasAtivas and sets precisaLogin false', async () => {
      mockN8nConfig();
      jwtService.verify.mockReturnValue({ sub: 42, email: 'a@b.c' });
      userRepo.findOne.mockResolvedValue({
        id: 42,
        email: 'a@b.c',
        enderecos: [{ cidade: 'Brasília' }],
      });
      candidaturaRepo.find.mockResolvedValue([
        {
          id: 1,
          status: StatusCandidatura.PRE_SELECIONADO,
          oferta: { edital: { numero_ano: '2026/1' } },
        },
        {
          id: 2,
          status: StatusCandidatura.CANCELADA,
          oferta: { edital: { numero_ano: '2026/2' } },
        },
      ]);
      fetchSpy.mockResolvedValue(
        makeOkResponse({ output: 'ok', sources: null, sentiment: null }),
      );

      const res = await service.chat(
        { chatInput: 'oi', sessionId: 's2' },
        'Bearer tok',
      );

      expect(jwtService.verify).toHaveBeenCalledWith('tok');
      expect(userRepo.findOne).toHaveBeenCalledWith({
        where: { id: 42 },
        relations: { enderecos: true },
      });
      expect(candidaturaRepo.find).toHaveBeenCalledWith({
        where: { id_usuario: 42 },
        relations: {
          oferta: { edital: true, curso: true, campus: true },
        },
      });

      const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
      expect(body).toEqual(
        expect.objectContaining({
          email: 'a@b.c',
          cidade: 'Brasília',
          candidaturasAtivas: ['2026/1'],
        }),
      );

      expect(res.precisaLogin).toBe(false);
      expect(interacaoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ id_usuario: 42 }),
      );
    });

    it('#2c authenticated: sends canonical next-step facts as contextoInscricoes', async () => {
      mockN8nConfig();
      jwtService.verify.mockReturnValue({ sub: 42, email: 'a@b.c' });
      userRepo.findOne.mockResolvedValue({
        id: 42,
        email: 'a@b.c',
        enderecos: [{ cidade: 'Brasília' }],
      });
      candidaturaRepo.find.mockResolvedValue([
        {
          id: 7,
          id_edital: 10,
          protocolo: 'PSI-2026-0007',
          status: StatusCandidatura.APROVADO,
          data_inscricao: '2026-01-10',
          tipo_vaga: 'AC',
          oferta: {
            id: 3,
            edital: { id: 10, numero_ano: '001/2026' },
            curso: { nome: 'Técnico em Hotelaria' },
            campus: { nome: 'Campus Planaltina' },
          },
        },
        {
          // Terminal: fora do contexto (só o funil ativo entra).
          id: 8,
          id_edital: 10,
          status: StatusCandidatura.REPROVADO,
          oferta: { edital: { id: 10, numero_ano: '001/2026' } },
        },
      ]);
      // Datas no futuro distante: mantêm `proxima etapa` determinístico
      // independentemente do relógio da máquina.
      etapaRepo.find.mockResolvedValue([
        {
          id: 1,
          tipo: TipoEtapaCronograma.MATRICULA,
          nome_exibido: 'Matrícula',
          data_inicio: new Date('2099-02-01T00:00:00'),
          data_fim: new Date('2099-02-10T23:59:00'),
          ordem: 1,
          override: EtapaStatusOverride.AUTOMATICO,
        },
      ]);
      fetchSpy.mockResolvedValue(
        makeOkResponse({ output: 'ok', sources: null, sentiment: null }),
      );

      await service.chat(
        { chatInput: 'quais são os meus próximos passos?' },
        'Bearer tok',
      );

      const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
      expect(body.candidaturasAtivas).toEqual(['001/2026']);
      expect(body.contextoInscricoes).toHaveLength(1);
      const [ctx] = body.contextoInscricoes;
      expect(ctx).toMatchObject({
        id: 7,
        protocolo: 'PSI-2026-0007',
        status: StatusCandidatura.APROVADO,
        status_label: 'aprovado',
        edital: { id: 10, numero_ano: '001/2026' },
        // O caminho do assistente não carrega o checklist (ciclo de módulos).
        documentos: null,
      });
      expect(ctx.cronograma.janelas.map((j: { nome: string }) => j.nome)).toEqual([
        'Matrícula',
      ]);
      expect(ctx.proximos_passos.join(' ')).toContain('Matrícula');
    });

    it('#2b without sessionId: mints one id and reuses it in n8n payload, audit row and response', async () => {
      mockN8nConfig();
      fetchSpy.mockResolvedValue(
        makeOkResponse({ output: 'ok', sources: null, sentiment: null }),
      );

      const res = await service.chat({ chatInput: 'oi' }, null);

      // Sem isso o payload sairia sem `sessionId` (JSON.stringify descarta
      // undefined) e o workflow do n8n falharia.
      expect(res.sessionId).toMatch(UUID_RE);
      const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
      expect(body.sessionId).toBe(res.sessionId);
      expect(interacaoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ session_id: res.sessionId }),
      );
    });

    it('#2c keeps the sessionId supplied by the client', async () => {
      mockN8nConfig();
      fetchSpy.mockResolvedValue(
        makeOkResponse({ output: 'ok', sources: null, sentiment: null }),
      );

      const res = await service.chat(
        { chatInput: 'oi', sessionId: 's-cliente' },
        null,
      );

      expect(res.sessionId).toBe('s-cliente');
      expect(JSON.parse(fetchSpy.mock.calls[0][1].body).sessionId).toBe(
        's-cliente',
      );
    });

    it('#3 rejects audio over 25MB', async () => {
      const oversized = Buffer.alloc(26_214_401, 0).toString('base64');
      await expect(
        service.chat({ chatInput: 'x', audio: oversized }, null),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.chat({ chatInput: 'x', audio: oversized }, null),
      ).rejects.toThrow(/25MB/);
    });

    it('#4 rejects invalid base64 audio', async () => {
      await expect(
        service.chat({ chatInput: 'x', audio: '!!!not-base64!!!' }, null),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('#5 falls back to FAQ when n8n is not configured', async () => {
      configService.get.mockReturnValue(null);
      hubService.getPublic.mockResolvedValue({
        faqs: [
          {
            id: 1,
            pergunta: 'Como me inscrever?',
            resposta: 'Resposta FAQ',
            ordem: 0,
            ativo: true,
          },
        ],
      });

      const res = await service.chat({
        chatInput: 'Quero saber: Como me inscrever? hoje mesmo',
      });

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(res.resposta).toBe('Resposta FAQ');
      expect(interacaoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ resposta_agente: 'Resposta FAQ' }),
      );
    });

    it('#6 falls back to generic message when fetch rejects', async () => {
      mockN8nConfig();
      fetchSpy.mockRejectedValue(new Error('network down'));

      const res = await service.chat({ chatInput: 'oi', sessionId: 's6' });

      expect(res.resposta).toBe(
        'Ainda não tenho essa informação. Fale com a central de atendimento ou consulte o edital oficial.',
      );
      expect(interacaoRepo.save).toHaveBeenCalled();
    });
  });

  describe('feedback', () => {
    it('#7 updates thumbs up/down', async () => {
      interacaoRepo.update.mockResolvedValue({ affected: 1 });

      const res = await service.feedback({ messageId: '7', thumbs: 'down' });

      expect(interacaoRepo.update).toHaveBeenCalledWith(
        { id: 7 },
        { thumbs: 'down' },
      );
      expect(res).toEqual({ ok: true });
    });

    it('#8 throws NotFoundException when interaction missing', async () => {
      interacaoRepo.update.mockResolvedValue({ affected: 0 });

      await expect(
        service.feedback({ messageId: '999', thumbs: 'up' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('enqueueIngestao', () => {
    it('#9 saves pendente insert row', async () => {
      await service.enqueueIngestao(5, 'insert' satisfies AssistantOperacao);

      expect(ingestaoRepo.create).toHaveBeenCalledWith({
        id_edital: 5,
        operacao: 'insert',
        status: 'pendente',
        source_id: null,
      });
      expect(ingestaoRepo.save).toHaveBeenCalledWith({
        id_edital: 5,
        operacao: 'insert',
        status: 'pendente',
        source_id: null,
      });
    });

    it('#9b stores source_id when provided', async () => {
      await service.enqueueIngestao(5, 'insert', 'edital-001-2026');

      expect(ingestaoRepo.create).toHaveBeenCalledWith({
        id_edital: 5,
        operacao: 'insert',
        status: 'pendente',
        source_id: 'edital-001-2026',
      });
    });

    it('#9c best-effort swallows a queue failure so the caller keeps working', async () => {
      ingestaoRepo.save.mockRejectedValueOnce(new Error('banco fora do ar'));

      await expect(
        service.enqueueIngestaoBestEffort(5, 'insert', 'edital-001-2026'),
      ).resolves.toBeUndefined();
    });
  });

  describe('requeueIngestoes', () => {
    it('#21 flips erro rows back to pendente and clears erro/enviado_em', async () => {
      ingestaoRepo.update.mockResolvedValue({ affected: 3 });

      const result = await service.requeueIngestoes();

      expect(ingestaoRepo.update).toHaveBeenCalledWith(
        { status: 'erro' },
        { status: 'pendente', erro: null, enviado_em: null },
      );
      expect(result).toEqual({ requeueados: 3 });
    });

    it('#21b restricts to the given ids', async () => {
      ingestaoRepo.update.mockResolvedValue({ affected: 1 });

      const result = await service.requeueIngestoes([12, 13]);

      expect(ingestaoRepo.update).toHaveBeenCalledWith(
        // O filtro de status nunca é dispensado: `enviado` não volta para a fila.
        expect.objectContaining({ status: 'erro' }),
        { status: 'pendente', erro: null, enviado_em: null },
      );
      const where = ingestaoRepo.update.mock.calls[0][0] as {
        id: { _value: number[] };
      };
      expect(where.id._value).toEqual([12, 13]);
      expect(result).toEqual({ requeueados: 1 });
    });

    it('#21c an empty id list means every erro row', async () => {
      ingestaoRepo.update.mockResolvedValue({ affected: 2 });

      await service.requeueIngestoes([]);

      expect(ingestaoRepo.update).toHaveBeenCalledWith(
        { status: 'erro' },
        { status: 'pendente', erro: null, enviado_em: null },
      );
    });
  });

  describe('enqueueReindexEditais', () => {
    it('#22 enqueues one insert per edital, with the derived source_id', async () => {
      editalRepo.find.mockResolvedValue([
        { id: 10, numero_ano: '001/2026' },
        { id: 11, numero_ano: '002/2026' },
      ]);
      ingestaoRepo.find.mockResolvedValue([]);

      const result = await service.enqueueReindexEditais();

      expect(ingestaoRepo.create).toHaveBeenCalledWith({
        id_edital: 10,
        operacao: 'insert',
        status: 'pendente',
        source_id: 'edital-001-2026',
      });
      expect(ingestaoRepo.create).toHaveBeenCalledWith({
        id_edital: 11,
        operacao: 'insert',
        status: 'pendente',
        source_id: 'edital-002-2026',
      });
      expect(result).toEqual({ enfileirados: 2, ignorados: 0 });
    });

    it('#22b skips editais that already have a pendente row', async () => {
      editalRepo.find.mockResolvedValue([
        { id: 10, numero_ano: '001/2026' },
        { id: 11, numero_ano: '002/2026' },
      ]);
      ingestaoRepo.find.mockResolvedValue([{ id_edital: 11 }]);

      const result = await service.enqueueReindexEditais();

      expect(ingestaoRepo.create).toHaveBeenCalledTimes(1);
      expect(ingestaoRepo.create).toHaveBeenCalledWith({
        id_edital: 10,
        operacao: 'insert',
        status: 'pendente',
        source_id: 'edital-001-2026',
      });
      expect(result).toEqual({ enfileirados: 1, ignorados: 1 });
    });

    it('#22c filters and caps the batch', async () => {
      editalRepo.find.mockResolvedValue([]);
      ingestaoRepo.find.mockResolvedValue([]);

      await service.enqueueReindexEditais({ publicado: true, limite: 25 });

      expect(editalRepo.find).toHaveBeenCalledWith({
        where: { publicado: true },
        order: { id: 'ASC' },
        take: 25,
      });
    });
  });

  describe('listIndexedDocs', () => {
    it('#23 filters by doc_type and drops rows without source_id', async () => {
      ingestaoRepo.query.mockResolvedValue([
        { source_id: 'pagina-inscricao', doc_type: 'pagina', hash: 'abc' },
        { source_id: 'faq-3', doc_type: 'faq', hash: null },
        { source_id: null, doc_type: 'curso', hash: 'def' },
      ]);

      const result = await service.listIndexedDocs(['pagina', 'faq', 'curso']);

      expect(ingestaoRepo.query).toHaveBeenCalledWith(
        expect.stringContaining(`metadata->>'doc_type' = ANY($1)`),
        [['pagina', 'faq', 'curso']],
      );
      expect(result).toEqual([
        { source_id: 'pagina-inscricao', doc_type: 'pagina', hash: 'abc' },
        { source_id: 'faq-3', doc_type: 'faq', hash: null },
      ]);
    });
  });

  describe('ingestJsonDocument', () => {
    function mockKbIngestConfig() {
      configService.get.mockImplementation((key: string) => {
        const map: Record<string, string | null> = {
          N8N_BASE_URL: null,
          N8N_CHAT_URL: null,
          N8N_INGEST_URL: null,
          N8N_KB_INGEST_URL: 'http://n8n.local/webhook/kb-ingest',
          N8N_USER: 'n8n-user',
          N8N_PASSWORD: 'n8n-pass',
        };
        return map[key] ?? null;
      });
    }

    const doc = {
      source_id: 'pagina-inscricao',
      doc_type: 'pagina' as const,
      title: 'Fazer a inscrição',
      source_url: '/',
      conteudo_hash: 'abc123',
      content: 'Fazer a inscrição\n\nAbra o curso...',
    };

    it('#24 dedups by source_id, then posts the JSON with the hash', async () => {
      mockKbIngestConfig();
      fetchSpy.mockResolvedValue(makeOkResponse({ ok: true }));

      const erro = await service.ingestJsonDocument(doc);

      expect(ingestaoRepo.query).toHaveBeenCalledWith(
        expect.stringContaining(`metadata->>'source_id' = $1`),
        ['pagina-inscricao'],
      );
      expect(ingestaoRepo.query.mock.invocationCallOrder[0]).toBeLessThan(
        fetchSpy.mock.invocationCallOrder[0],
      );
      expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toEqual({
        source_id: 'pagina-inscricao',
        title: 'Fazer a inscrição',
        source_url: '/',
        doc_type: 'pagina',
        vigente: true,
        conteudo_hash: 'abc123',
        content: 'Fazer a inscrição\n\nAbra o curso...',
      });
      expect(erro).toBeNull();
    });

    it('#24b reports an error instead of throwing', async () => {
      mockKbIngestConfig();
      ingestaoRepo.query.mockRejectedValueOnce(new Error('sem conexão'));

      const erro = await service.ingestJsonDocument(doc);

      expect(erro).toContain('dedup:');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('#24c refuses to post when the webhook is unconfigured', async () => {
      configService.get.mockReturnValue(null);

      const erro = await service.ingestJsonDocument(doc);

      expect(erro).toBe('N8N_KB_INGEST_URL não configurado');
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('flushIngestoes', () => {
    it('#10 sends full payload for insert and marks enviado', async () => {
      mockN8nConfig();
      ingestaoRepo.find.mockResolvedValue([
        { id: 1, id_edital: 10, operacao: 'insert', status: 'pendente' },
      ]);
      editalRepo.findOne.mockResolvedValue(fullEdital);
      fetchSpy.mockResolvedValue(makeOkResponse({ ok: true }));

      const result = await service.flushIngestoes();

      expect(fetchSpy).toHaveBeenCalledWith(
        'http://n8n.local/webhook/ingest',
        expect.objectContaining({ method: 'POST' }),
      );
      const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
      expect(body).toEqual([
        {
          id: 10,
          numero_ano: '001/2026',
          metodo_selecao: MetodoSelecao.ALEATORIO,
          termos_modo: TermosModo.URL,
          termos_valor: 'https://example.com/termos.pdf',
          link_oficial: 'https://example.com/edital.pdf',
          publicado: true,
          inscricoes_abertas: true,
        },
      ]);
      expect(ingestaoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 1,
          id_edital: 10,
          operacao: 'insert',
          status: 'enviado',
          erro: null,
        }),
      );
      const savedItem = (ingestaoRepo.save as jest.Mock).mock.calls[0][0];
      expect(savedItem.enviado_em).toBeInstanceOf(Date);
      expect(result).toEqual({
        enviados: 1,
        erros: 0,
        detalhes: [
          expect.objectContaining({
            id: 1,
            id_edital: 10,
            operacao: 'insert',
            status: 'enviado',
          }),
        ],
      });
    });

    it('#11 delete sends only id', async () => {
      mockN8nConfig();
      ingestaoRepo.find.mockResolvedValue([
        { id: 2, id_edital: 10, operacao: 'delete', status: 'pendente' },
      ]);
      fetchSpy.mockResolvedValue(makeOkResponse({ ok: true }));

      await service.flushIngestoes();

      const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
      expect(body).toEqual([{ id: 10 }]);
      expect(editalRepo.findOne).not.toHaveBeenCalled();
    });

    it('#12 no n8n config marks all items erro', async () => {
      configService.get.mockReturnValue(null);
      ingestaoRepo.find.mockResolvedValue([
        { id: 3, id_edital: 10, operacao: 'insert', status: 'pendente' },
      ]);

      const result = await service.flushIngestoes();

      expect(ingestaoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 3,
          status: 'erro',
          erro: 'N8N_INGEST_URL não configurado',
        }),
      );
      expect(result).toEqual({
        enviados: 0,
        erros: 1,
        detalhes: [
          expect.objectContaining({
            id: 3,
            status: 'erro',
            erro: 'N8N_INGEST_URL não configurado',
          }),
        ],
      });
    });

    it('#13 edital missing marks item erro', async () => {
      mockN8nConfig();
      ingestaoRepo.find.mockResolvedValue([
        { id: 4, id_edital: 999, operacao: 'update', status: 'pendente' },
      ]);
      editalRepo.findOne.mockResolvedValue(null);
      fetchSpy.mockResolvedValue(makeOkResponse({ ok: true }));

      const result = await service.flushIngestoes();

      expect(ingestaoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 4,
          status: 'erro',
          erro: 'Edital não encontrado',
        }),
      );
      expect(result).toEqual({
        enviados: 0,
        erros: 1,
        detalhes: [
          expect.objectContaining({
            id: 4,
            status: 'erro',
            erro: 'Edital não encontrado',
          }),
        ],
      });
    });

    it('#14 empty queue returns zeros without fetching', async () => {
      ingestaoRepo.find.mockResolvedValue([]);

      const result = await service.flushIngestoes();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(result).toEqual({ enviados: 0, erros: 0, detalhes: [] });
    });
  });

  describe('flushIngestoes (kb-ingest)', () => {
    function mockKbIngestConfig() {
      configService.get.mockImplementation((key: string) => {
        const map: Record<string, string | null> = {
          N8N_BASE_URL: null,
          N8N_CHAT_URL: null,
          N8N_INGEST_URL: null,
          N8N_KB_INGEST_URL: 'http://n8n.local/webhook/kb-ingest',
          N8N_USER: 'n8n-user',
          N8N_PASSWORD: 'n8n-pass',
        };
        return map[key] ?? null;
      });
    }

    it('#16 sends metadata JSON plus one multipart per PDF', async () => {
      mockKbIngestConfig();
      ingestaoRepo.find.mockResolvedValue([
        {
          id: 1,
          id_edital: 10,
          operacao: 'insert',
          status: 'pendente',
          source_id: 'edital-001-2026',
        },
      ]);
      editalRepo.findOne.mockResolvedValue(fullEdital);
      editalArquivoQb.getMany.mockResolvedValue([
        {
          id: 99,
          arquivo: Buffer.from('%PDF-1.4 original'),
          criado_em: new Date('2026-01-10T00:00:00.000Z'),
        },
        {
          id: 120,
          arquivo: Buffer.from('%PDF-1.4 retificacao'),
          criado_em: new Date('2026-05-15T00:00:00.000Z'),
        },
      ]);
      fetchSpy.mockResolvedValue(makeOkResponse({ ok: true }));

      const result = await service.flushIngestoes();

      // 1 documento de metadados + 2 PDFs do histórico.
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(result.enviados).toBe(1);
      expect(result.erros).toBe(0);

      // Primeira chamada: JSON de metadados com o source_id base.
      const metaInit = fetchSpy.mock.calls[0][1];
      expect(metaInit.headers).toEqual({
        'Content-Type': 'application/json',
        Authorization:
          'Basic ' + Buffer.from('n8n-user:n8n-pass').toString('base64'),
      });
      expect(JSON.parse(metaInit.body)).toEqual(
        expect.objectContaining({
          source_id: 'edital-001-2026',
          title: '001/2026',
          // Sem `edital_id`/`numero_ano` no topo, o workflow não tem de onde
          // tirar os metadados dos chunks (o `data` vira o *texto* indexado).
          edital_id: 10,
          numero_ano: '001/2026',
        }),
      );

      // Demais chamadas: multipart, um por PDF, com source_id por arquivo.
      for (const call of fetchSpy.mock.calls.slice(1)) {
        expect(call[1].body).toBeInstanceOf(FormData);
        expect(call[1].headers).toEqual({
          Authorization:
            'Basic ' + Buffer.from('n8n-user:n8n-pass').toString('base64'),
        });
      }
      const pdf1 = fetchSpy.mock.calls[1][1].body as FormData;
      expect(pdf1.get('source_id')).toBe('edital-001-2026#pdf-99');
      expect(pdf1.get('edital_id')).toBe('10');
      expect(pdf1.get('numero_ano')).toBe('001/2026');
      expect(pdf1.get('pdf_id')).toBe('99');
      expect(pdf1.get('pdf_created_at')).toBe('2026-01-10T00:00:00.000Z');
      expect(pdf1.get('vigente')).toBe('false');

      const pdf2 = fetchSpy.mock.calls[2][1].body as FormData;
      expect(pdf2.get('source_id')).toBe('edital-001-2026#pdf-120');
      expect(pdf2.get('edital_id')).toBe('10');
      expect(pdf2.get('pdf_created_at')).toBe('2026-05-15T00:00:00.000Z');
      expect(pdf2.get('vigente')).toBe('true');
    });

    it('#16d insert dedups by source_id before sending anything', async () => {
      mockKbIngestConfig();
      ingestaoRepo.find.mockResolvedValue([
        {
          id: 5,
          id_edital: 10,
          operacao: 'insert',
          status: 'pendente',
          source_id: 'edital-001-2026',
        },
      ]);
      editalRepo.findOne.mockResolvedValue(fullEdital);
      editalArquivoQb.getMany.mockResolvedValue([]);
      fetchSpy.mockResolvedValue(makeOkResponse({ ok: true }));

      await service.flushIngestoes();

      expect(ingestaoRepo.query).toHaveBeenCalledWith(
        expect.stringContaining(`metadata->>'source_id' LIKE $1 || '#pdf-%'`),
        ['edital-001-2026'],
      );
      // A limpeza é pré-condição: roda antes de qualquer POST.
      expect(ingestaoRepo.query.mock.invocationCallOrder[0]).toBeLessThan(
        fetchSpy.mock.invocationCallOrder[0],
      );
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('#16e update resolves source_id from the edital and dedups too', async () => {
      mockKbIngestConfig();
      ingestaoRepo.find.mockResolvedValue([
        {
          id: 6,
          id_edital: 10,
          operacao: 'update',
          status: 'pendente',
          source_id: null,
        },
      ]);
      editalRepo.findOne.mockResolvedValue(fullEdital);
      editalArquivoQb.getMany.mockResolvedValue([]);
      fetchSpy.mockResolvedValue(makeOkResponse({ ok: true }));

      await service.flushIngestoes();

      expect(ingestaoRepo.query).toHaveBeenCalledWith(
        expect.stringContaining(`metadata->>'source_id' = $1`),
        ['edital-001-2026'],
      );
    });

    it('#16f aborts the item without POSTing when the dedup delete fails', async () => {
      mockKbIngestConfig();
      ingestaoRepo.find.mockResolvedValue([
        {
          id: 7,
          id_edital: 10,
          operacao: 'insert',
          status: 'pendente',
          source_id: 'edital-001-2026',
        },
      ]);
      editalRepo.findOne.mockResolvedValue(fullEdital);
      ingestaoRepo.query.mockRejectedValueOnce(
        new Error('relation "public.psi_knowledge_base" does not exist'),
      );

      const result = await service.flushIngestoes();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(result.enviados).toBe(0);
      expect(result.erros).toBe(1);
      expect(ingestaoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'erro',
          erro: expect.stringContaining('dedup:'),
        }),
      );
    });

    it('#16b sends only metadata JSON when the edital has no PDF', async () => {
      mockKbIngestConfig();
      ingestaoRepo.find.mockResolvedValue([
        {
          id: 1,
          id_edital: 10,
          operacao: 'insert',
          status: 'pendente',
          source_id: 'edital-001-2026',
        },
      ]);
      editalRepo.findOne.mockResolvedValue({
        ...fullEdital,
        ofertas: [
          {
            turno: 'NOTURNO',
            vagas_totais: 40,
            curso: {
              nome: 'Técnico em Desenvolvimento de Sistemas',
              eixo_tecnologico: 'Tecnologia da Informação',
              area_conhecimento: 'Tecnologia da Informação',
              requisito_escolaridade: 'Ensino Médio completo',
            },
            campus: { nome: 'Taguatinga' },
          },
        ],
      });
      etapaRepo.find.mockResolvedValue([
        {
          tipo: 'MATRICULA',
          nome_exibido: 'Matrícula',
          data_inicio: new Date('2026-02-01T00:00:00.000Z'),
          data_fim: new Date('2026-02-10T00:00:00.000Z'),
          descricao: null,
        },
      ]);
      editalArquivoQb.getMany.mockResolvedValue([]);
      fetchSpy.mockResolvedValue(makeOkResponse({ ok: true }));

      const result = await service.flushIngestoes();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
      expect(body).toEqual({
        source_id: 'edital-001-2026',
        title: '001/2026',
        source_url: 'https://example.com/edital.pdf',
        // Metadados que o workflow grava nos chunks (o `data` é o texto).
        doc_type: 'metadata',
        edital_id: 10,
        numero_ano: '001/2026',
        vigente: true,
        data: {
          id: 10,
          numero_ano: '001/2026',
          metodo_selecao: MetodoSelecao.ALEATORIO,
          termos_modo: TermosModo.URL,
          termos_valor: 'https://example.com/termos.pdf',
          link_oficial: 'https://example.com/edital.pdf',
          publicado: true,
          inscricoes_abertas: true,
          // Ofertas e cronograma entram no documento: são as respostas de
          // "quantas vagas?" e "quando é a matrícula?".
          ofertas: [
            {
              curso: 'Técnico em Desenvolvimento de Sistemas',
              eixo_tecnologico: 'Tecnologia da Informação',
              area_conhecimento: 'Tecnologia da Informação',
              requisito_escolaridade: 'Ensino Médio completo',
              campus: 'Taguatinga',
              turno: 'NOTURNO',
              vagas_totais: 40,
            },
          ],
          cronograma: [
            {
              tipo: 'MATRICULA',
              nome_exibido: 'Matrícula',
              data_inicio: '2026-02-01T00:00:00.000Z',
              data_fim: '2026-02-10T00:00:00.000Z',
              descricao: null,
            },
          ],
        },
      });
      expect(result.enviados).toBe(1);
      expect(result.erros).toBe(0);
    });

    it('#16c marks erro naming the PDF that failed', async () => {
      mockKbIngestConfig();
      ingestaoRepo.find.mockResolvedValue([
        {
          id: 1,
          id_edital: 10,
          operacao: 'insert',
          status: 'pendente',
          source_id: 'edital-001-2026',
        },
      ]);
      editalRepo.findOne.mockResolvedValue(fullEdital);
      editalArquivoQb.getMany.mockResolvedValue([
        {
          id: 99,
          arquivo: Buffer.from('%PDF-1.4 original'),
          criado_em: new Date('2026-01-10T00:00:00.000Z'),
        },
      ]);
      fetchSpy
        .mockResolvedValueOnce(makeOkResponse({ ok: true }))
        .mockResolvedValueOnce(makeOkResponse({ error: 'boom' }, 500));

      const result = await service.flushIngestoes();

      expect(result.enviados).toBe(0);
      expect(result.erros).toBe(1);
      expect(ingestaoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 1,
          status: 'erro',
          erro: 'pdf 99: HTTP 500',
        }),
      );
    });

    it('#17 delete removes metadata and every PDF source_id', async () => {
      mockKbIngestConfig();
      ingestaoRepo.find.mockResolvedValue([
        {
          id: 2,
          id_edital: 10,
          operacao: 'delete',
          status: 'pendente',
          source_id: 'edital-001-2026',
        },
      ]);
      ingestaoRepo.query.mockResolvedValue([]);

      const result = await service.flushIngestoes();

      expect(ingestaoRepo.query).toHaveBeenCalledWith(
        expect.stringContaining(`metadata->>'source_id' LIKE $1 || '#pdf-%'`),
        ['edital-001-2026'],
      );
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(result.enviados).toBe(1);
      expect(result.erros).toBe(0);
    });

    it('#18 delete resolves source_id from edital when queue has none', async () => {
      mockKbIngestConfig();
      ingestaoRepo.find.mockResolvedValue([
        {
          id: 3,
          id_edital: 10,
          operacao: 'delete',
          status: 'pendente',
          source_id: null,
        },
      ]);
      editalRepo.findOne.mockResolvedValue(fullEdital);
      ingestaoRepo.query.mockResolvedValue([]);

      await service.flushIngestoes();

      expect(ingestaoRepo.query).toHaveBeenCalledWith(
        expect.stringContaining(`metadata->>'source_id' = $1`),
        ['edital-001-2026'],
      );
    });

    it('#19 marks erro when kb-ingest lacks credentials', async () => {
      configService.get.mockImplementation((key: string) =>
        key === 'N8N_KB_INGEST_URL'
          ? 'http://n8n.local/webhook/kb-ingest'
          : null,
      );
      ingestaoRepo.find.mockResolvedValue([
        {
          id: 4,
          id_edital: 10,
          operacao: 'insert',
          status: 'pendente',
          source_id: 'edital-001-2026',
        },
      ]);

      const result = await service.flushIngestoes();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(result.erros).toBe(1);
      expect(ingestaoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 4,
          status: 'erro',
          erro: 'N8N_KB_INGEST_URL sem credenciais Basic Auth',
        }),
      );
    });
  });

  describe('listAuditoria / listIngestoes', () => {
    it('#15 lists interacoes ordered DESC take 200', async () => {
      interacaoRepo.find.mockResolvedValue([]);
      await service.listAuditoria();
      expect(interacaoRepo.find).toHaveBeenCalledWith({
        order: { id: 'DESC' },
        take: 200,
      });
    });

    it('#15b lists ingestoes ordered DESC take 200', async () => {
      ingestaoRepo.find.mockResolvedValue([]);
      await service.listIngestoes();
      expect(ingestaoRepo.find).toHaveBeenCalledWith({
        order: { id: 'DESC' },
        take: 200,
      });
    });
  });

  describe('status', () => {
    function mockStatusConfig() {
      configService.get.mockImplementation((key: string) => {
        const map: Record<string, string | null> = {
          N8N_CHAT_URL: 'https://n8n.example.com/webhook/chat',
          N8N_KB_INGEST_URL: 'https://n8n.example.com/webhook/kb-ingest',
          N8N_EMAIL_ENDPOINT: null,
          N8N_PPI_ANALYSIS_URL: 'not-a-url',
          N8N_USER: 'n8n-user',
          N8N_PASSWORD: 'n8n-pass',
        };
        return map[key] ?? null;
      });
    }

    function mockLogQueryBuilder(rows: unknown[]) {
      const qb = {
        distinctOn: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(rows),
      };
      webhookLogRepo.createQueryBuilder.mockReturnValue(qb);
      return qb;
    }

    it('#20 reports config, host and last call per webhook', async () => {
      mockStatusConfig();
      mockLogQueryBuilder([
        {
          webhook: 'chat',
          ok: true,
          http_code: 200,
          duracao_ms: 120,
          erro: null,
          criado_em: new Date('2026-11-28T10:00:00.000Z'),
        },
      ]);

      const result = await service.status();

      expect(result.credenciais).toBe(true);
      expect(result.avisos).toEqual([
        'N8N_PPI_ANALYSIS_URL inválido: não é uma URL absoluta (use https://host/webhook/...)',
      ]);

      const chat = result.webhooks.find((w) => w.envVar === 'N8N_CHAT_URL');
      expect(chat).toEqual(
        expect.objectContaining({
          configurado: true,
          valida: true,
          host: 'n8n.example.com',
          ultima_chamada: expect.objectContaining({ ok: true, http_code: 200 }),
        }),
      );

      const email = result.webhooks.find(
        (w) => w.envVar === 'N8N_EMAIL_ENDPOINT',
      );
      expect(email).toEqual(
        expect.objectContaining({
          configurado: false,
          host: null,
          ultima_chamada: null,
        }),
      );
    });

    it('#20b flags missing credentials', async () => {
      configService.get.mockImplementation((key: string) =>
        key === 'N8N_CHAT_URL' ? 'https://n8n.example.com/webhook/chat' : null,
      );
      mockLogQueryBuilder([]);

      const result = await service.status();

      expect(result.credenciais).toBe(false);
      expect(result.avisos).toEqual(
        expect.arrayContaining([
          'N8N_KB_INGEST_URL não configurado',
          'N8N_USER/N8N_PASSWORD ausentes (Basic Auth desativado)',
        ]),
      );
    });
  });
});
