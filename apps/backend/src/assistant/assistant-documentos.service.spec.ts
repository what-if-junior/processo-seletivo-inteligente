import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AssistantDocumentosService } from './assistant-documentos.service';
import { AssistantService } from './assistant.service';
import { AssistantPagina } from './entities/assistant-pagina.entity';
import { Curso } from '../cursos/entities/curso.entity';
import { HubService } from '../hub/hub.service';
import { conteudoHash } from './conteudo-hash.util';

describe('AssistantDocumentosService', () => {
  let service: AssistantDocumentosService;

  const paginaRepo = { find: jest.fn() };
  const cursoRepo = { find: jest.fn() };
  const hubService = { getPublic: jest.fn() };
  const assistantService = {
    listIndexedDocs: jest.fn(),
    ingestJsonDocument: jest.fn(),
    deleteKbChunksBySourceId: jest.fn(),
  };

  const pagina = {
    slug: 'inscricao',
    titulo: 'Fazer a inscrição',
    rota: '/',
    conteudo: 'Abra o curso pretendido e toque em INSCREVER-SE.',
    ordem: 1,
    ativo: true,
  } as AssistantPagina;

  const faq = {
    id: 3,
    pergunta: 'Como me inscrever?',
    resposta: 'Acesse a Home e escolha um curso com inscrição aberta.',
    ordem: 1,
    ativo: true,
  };

  const curso = {
    id: 1,
    nome: 'Técnico em Desenvolvimento de Sistemas',
    eixo_tecnologico: 'Tecnologia da Informação',
    area_conhecimento: 'Tecnologia da Informação',
    requisito_escolaridade: 'Ensino Médio completo',
    ofertas: [
      {
        turno: 'NOTURNO',
        vagas_totais: 40,
        campus: { nome: 'Taguatinga' },
        edital: {
          numero_ano: '001/2026',
          publicado: true,
          inscricoes_abertas: true,
        },
      },
    ],
  } as unknown as Curso;

  /** Hash do texto exatamente como `paginaPayload` o monta. */
  const hashPagina = conteudoHash(`${pagina.titulo}\n\n${pagina.conteudo}`);
  const hashFaq = conteudoHash(`${faq.pergunta}\n\n${faq.resposta}`);

  function mockFontes(opts: {
    paginas?: AssistantPagina[];
    faqs?: unknown[];
    cursos?: Curso[];
  }) {
    paginaRepo.find.mockResolvedValue(opts.paginas ?? []);
    hubService.getPublic.mockResolvedValue({ faqs: opts.faqs ?? [] });
    cursoRepo.find.mockResolvedValue(opts.cursos ?? []);
  }

  /** Nenhum documento indexado ainda. */
  function mockIndiceVazio() {
    assistantService.listIndexedDocs.mockResolvedValue([]);
    assistantService.ingestJsonDocument.mockResolvedValue(null);
    assistantService.deleteKbChunksBySourceId.mockResolvedValue(undefined);
  }

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AssistantDocumentosService,
        { provide: getRepositoryToken(AssistantPagina), useValue: paginaRepo },
        { provide: getRepositoryToken(Curso), useValue: cursoRepo },
        { provide: HubService, useValue: hubService },
        { provide: AssistantService, useValue: assistantService },
      ],
    }).compile();

    service = module.get(AssistantDocumentosService);
  });

  it('indexa página, FAQ e curso quando o índice está vazio', async () => {
    mockFontes({ paginas: [pagina], faqs: [faq], cursos: [curso] });
    mockIndiceVazio();

    const result = await service.syncDocumentos();

    expect(assistantService.ingestJsonDocument).toHaveBeenCalledTimes(3);
    expect(assistantService.ingestJsonDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        source_id: 'pagina-inscricao',
        doc_type: 'pagina',
        title: 'Fazer a inscrição',
        source_url: '/',
        conteudo_hash: hashPagina,
        content: `${pagina.titulo}\n\n${pagina.conteudo}`,
      }),
    );
    expect(assistantService.ingestJsonDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        source_id: 'faq-3',
        doc_type: 'faq',
        conteudo_hash: hashFaq,
      }),
    );
    expect(assistantService.ingestJsonDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        source_id: 'curso-1',
        doc_type: 'curso',
        title: curso.nome,
      }),
    );
    expect(result.indexados).toBe(3);
    expect(result.erros).toBe(0);
    expect(assistantService.deleteKbChunksBySourceId).not.toHaveBeenCalled();
  });

  it('só lê os doc_types que ele mesmo mantém', async () => {
    mockFontes({ paginas: [pagina] });
    mockIndiceVazio();

    await service.syncDocumentos();

    // `metadata` e `pdf` pertencem ao caminho de edital: varrê-los separaria o
    // documento de metadados de um processo dos chunks dos seus PDFs.
    expect(assistantService.listIndexedDocs).toHaveBeenCalledWith([
      'pagina',
      'faq',
      'curso',
    ]);
  });

  it('não reenvia documento cujo hash já confere', async () => {
    mockFontes({ paginas: [pagina], faqs: [faq] });
    mockIndiceVazio();
    assistantService.listIndexedDocs.mockResolvedValue([
      { source_id: 'pagina-inscricao', doc_type: 'pagina', hash: hashPagina },
      { source_id: 'faq-3', doc_type: 'faq', hash: hashFaq },
    ]);

    const result = await service.syncDocumentos();

    expect(assistantService.ingestJsonDocument).not.toHaveBeenCalled();
    expect(result).toEqual({ indexados: 0, orfaos: 0, erros: 0, detalhes: [] });
  });

  it('reindexa quando o texto da página muda', async () => {
    mockFontes({ paginas: [pagina] });
    mockIndiceVazio();
    assistantService.listIndexedDocs.mockResolvedValue([
      {
        source_id: 'pagina-inscricao',
        doc_type: 'pagina',
        hash: 'hash-antigo',
      },
    ]);

    const result = await service.syncDocumentos();

    expect(assistantService.ingestJsonDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        source_id: 'pagina-inscricao',
        conteudo_hash: hashPagina,
      }),
    );
    expect(result.indexados).toBe(1);
  });

  it('reindexa o curso quando as vagas da oferta mudam', async () => {
    const cursoComMaisVagas = {
      ...curso,
      ofertas: [{ ...curso.ofertas![0], vagas_totais: 50 }],
    } as Curso;
    mockFontes({ cursos: [cursoComMaisVagas] });
    mockIndiceVazio();
    const hashAntigo = conteudoHash(
      'Curso: Técnico em Desenvolvimento de Sistemas\n' +
        'Processos seletivos que ofertam este curso:\n' +
        '- processo 001/2026, campus Taguatinga, turno noturno, 40 vagas, inscrições abertas.',
    );
    assistantService.listIndexedDocs.mockResolvedValue([
      { source_id: 'curso-1', doc_type: 'curso', hash: hashAntigo },
    ]);

    await service.syncDocumentos();

    const enviado = assistantService.ingestJsonDocument.mock.calls[0][0];
    expect(enviado.conteudo_hash).not.toBe(hashAntigo);
    expect(enviado.content).toContain('50 vagas');
  });

  it('remove os chunks de documento que não existe mais', async () => {
    mockFontes({ paginas: [pagina] });
    mockIndiceVazio();
    assistantService.listIndexedDocs.mockResolvedValue([
      { source_id: 'pagina-inscricao', doc_type: 'pagina', hash: hashPagina },
      { source_id: 'faq-9', doc_type: 'faq', hash: 'abc' },
    ]);

    const result = await service.syncDocumentos();

    expect(assistantService.deleteKbChunksBySourceId).toHaveBeenCalledTimes(1);
    expect(assistantService.deleteKbChunksBySourceId).toHaveBeenCalledWith(
      'faq-9',
    );
    expect(result.orfaos).toBe(1);
    expect(result.detalhes).toEqual([
      { source_id: 'faq-9', doc_type: 'faq', acao: 'orfao' },
    ]);
  });

  it('um documento que falha não impede os outros', async () => {
    mockFontes({ paginas: [pagina], faqs: [faq], cursos: [curso] });
    mockIndiceVazio();
    assistantService.ingestJsonDocument
      .mockResolvedValueOnce('N8N_KB_INGEST_URL não configurado')
      .mockResolvedValue(null);

    const result = await service.syncDocumentos();

    expect(assistantService.ingestJsonDocument).toHaveBeenCalledTimes(3);
    expect(result.indexados).toBe(2);
    expect(result.erros).toBe(1);
    expect(result.detalhes[0]).toEqual({
      source_id: 'pagina-inscricao',
      doc_type: 'pagina',
      acao: 'erro',
      erro: 'N8N_KB_INGEST_URL não configurado',
    });
  });

  it('`force` reenvia mesmo com o hash em dia', async () => {
    mockFontes({ paginas: [pagina] });
    mockIndiceVazio();
    assistantService.listIndexedDocs.mockResolvedValue([
      { source_id: 'pagina-inscricao', doc_type: 'pagina', hash: hashPagina },
    ]);

    const result = await service.syncDocumentos({ force: true });

    expect(assistantService.ingestJsonDocument).toHaveBeenCalledTimes(1);
    expect(result.indexados).toBe(1);
  });

  it('serializa as passagens: a segunda só começa quando a primeira termina', async () => {
    mockFontes({ paginas: [pagina] });
    mockIndiceVazio();
    const pendentes: Array<() => void> = [];
    assistantService.listIndexedDocs.mockImplementation(
      () =>
        new Promise((resolve) => {
          pendentes.push(() => resolve([]));
        }),
    );

    const primeira = service.syncDocumentos();
    const segunda = service.syncDocumentos();
    // Deixa a primeira passagem chegar até a leitura do índice (ela carrega as
    // fontes antes, em `Promise.all`).
    await new Promise((resolve) => setImmediate(resolve));

    // Sem a fila interna, a segunda passagem já teria lido o índice (e as duas
    // poderiam apagar/inserir os mesmos chunks ao mesmo tempo).
    expect(assistantService.listIndexedDocs).toHaveBeenCalledTimes(1);

    pendentes[0]();
    await new Promise((resolve) => setImmediate(resolve));
    expect(assistantService.listIndexedDocs).toHaveBeenCalledTimes(2);

    pendentes[1]();
    await Promise.all([primeira, segunda]);
  });

  it('uma falha na passagem não trava as seguintes', async () => {
    mockFontes({ paginas: [pagina] });
    mockIndiceVazio();
    assistantService.listIndexedDocs.mockRejectedValueOnce(
      new Error('relation "AssistantPaginas" does not exist'),
    );

    await expect(service.syncDocumentos()).rejects.toThrow(/AssistantPaginas/);

    const result = await service.syncDocumentos();
    expect(result.indexados).toBe(1);
  });

  it('no boot, avisa uma vez quando a tabela ainda não existe', async () => {
    mockFontes({ paginas: [pagina] });
    mockIndiceVazio();
    const warnSpy = jest
      .spyOn(service['logger'], 'warn')
      .mockImplementation(() => undefined);
    paginaRepo.find.mockRejectedValue(
      new Error('relation "AssistantPaginas" does not exist'),
    );

    await service.onApplicationBootstrap();
    await service.onApplicationBootstrap();

    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});
