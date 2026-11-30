import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { EtapaStatusOverride, StatusCandidatura, TipoEtapaCronograma } from '@repo/types';
import { Candidatura } from './entities/candidatura.entity';
import { CronogramaEtapa } from '../cronograma/entities/cronograma-etapa.entity';
import { DocumentosService } from '../documentos/documentos.service';
import { MeInscricoesService } from './me-inscricoes.service';

/**
 * O relógio é injetado em toda chamada, então as janelas do cronograma ficam
 * determinísticas. `AGORA` fica dentro da janela de INSCRICAO e antes de
 * RESULTADO_FINAL / MATRICULA dos fixtures.
 */
const AGORA = new Date('2026-03-05T12:00:00');

function etapa(
  over: Partial<CronogramaEtapa> & Pick<CronogramaEtapa, 'tipo'>,
): CronogramaEtapa {
  return {
    id: 1,
    id_edital: 10,
    nome_exibido: String(over.tipo),
    data_inicio: new Date('2026-03-01T00:00:00'),
    data_fim: new Date('2026-03-10T23:59:00'),
    ordem: 1,
    override: EtapaStatusOverride.AUTOMATICO,
    elegivel_impugnacao: false,
    elegivel_recurso: false,
    ...over,
  } as CronogramaEtapa;
}

function candidatura(over: Partial<Candidatura> = {}): Candidatura {
  return {
    id: 7,
    id_usuario: 42,
    id_oferta: 3,
    id_edital: 10,
    data_inscricao: '2026-02-20',
    status: StatusCandidatura.INSCRICAO_RECEBIDA,
    tipo_vaga: 'AC',
    protocolo: 'PSI-2026-0007',
    oferta: {
      id: 3,
      id_edital: 10,
      id_curso: 1,
      id_campus: 2,
      curso: { nome: 'Técnico em Hotelaria' },
      campus: { nome: 'Campus Planaltina' },
      edital: { id: 10, numero_ano: '001/2026' },
    },
    ...over,
  } as unknown as Candidatura;
}

const checklistComPendencia = {
  configurado: true,
  pode_upload: true,
  uploads_ocultos: false,
  entrega: null,
  exigencias: [
    {
      id_tipo_documento: 1,
      nome: 'RG',
      id_tipo_base: 1,
      fase: 'INSCRICAO',
      obrigatorio: true,
      match: null,
    },
    {
      id_tipo_documento: 2,
      nome: 'Histórico escolar',
      id_tipo_base: 2,
      fase: 'INSCRICAO',
      obrigatorio: false,
      match: { id_documento_conta: 9, nome_arquivo: 'h.pdf' },
    },
  ],
};

describe('MeInscricoesService', () => {
  let service: MeInscricoesService;

  const candidaturaRepo = { find: jest.fn() };
  const etapaRepo = { find: jest.fn() };
  const documentosService = { listReutilizaveis: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    etapaRepo.find.mockResolvedValue([]);
    documentosService.listReutilizaveis.mockResolvedValue({
      configurado: false,
      pode_upload: false,
      uploads_ocultos: false,
      entrega: null,
      exigencias: [],
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MeInscricoesService,
        { provide: getRepositoryToken(Candidatura), useValue: candidaturaRepo },
        { provide: getRepositoryToken(CronogramaEtapa), useValue: etapaRepo },
        { provide: DocumentosService, useValue: documentosService },
      ],
    }).compile();
    service = module.get(MeInscricoesService);
  });

  it('rejects an invalid user id instead of querying the database', async () => {
    await expect(service.listarVigentes(Number.NaN)).rejects.toThrow(
      BadRequestException,
    );
    expect(candidaturaRepo.find).not.toHaveBeenCalled();
  });

  it('always scopes the query by the authenticated user', async () => {
    candidaturaRepo.find.mockResolvedValue([]);
    await service.listarVigentes(42, AGORA);

    expect(candidaturaRepo.find).toHaveBeenCalledWith({
      where: { id_usuario: 42 },
      relations: { oferta: { edital: true, curso: true, campus: true } },
      order: { id: 'ASC' },
    });
  });

  it('keeps only funnel-active candidaturas (aprovado in, reprovado out)', async () => {
    candidaturaRepo.find.mockResolvedValue([
      candidatura({ id: 7, status: StatusCandidatura.APROVADO }),
      candidatura({ id: 8, status: StatusCandidatura.REPROVADO }),
      candidatura({ id: 9, status: StatusCandidatura.CANCELADA }),
      candidatura({ id: 10, status: StatusCandidatura.MATRICULADO }),
    ]);

    const res = await service.listarVigentes(42, AGORA);

    expect(res.inscricoes.map((i) => i.id)).toEqual([7]);
    expect(res.inscricoes[0].status_label).toBe('aprovado');
  });

  it('reports pending documents and marks the ones already matched', async () => {
    candidaturaRepo.find.mockResolvedValue([candidatura()]);
    documentosService.listReutilizaveis.mockResolvedValue(checklistComPendencia);

    const [inscricao] = (await service.listarVigentes(42, AGORA)).inscricoes;

    expect(documentosService.listReutilizaveis).toHaveBeenCalledWith(7, 42);
    expect(inscricao.documentos).toMatchObject({
      configurado: true,
      total_pendentes: 1,
      total_obrigatorios_pendentes: 1,
      pendentes: [{ nome: 'RG', obrigatorio: true }],
    });
    expect(inscricao.proximos_passos.join(' ')).toContain('RG');
  });

  it('degrades to documentos:null when the checklist fails, without dropping the inscription', async () => {
    candidaturaRepo.find.mockResolvedValue([candidatura()]);
    documentosService.listReutilizaveis.mockRejectedValue(
      new Error('edital sem exigências'),
    );

    const res = await service.listarVigentes(42, AGORA);

    expect(res.inscricoes).toHaveLength(1);
    expect(res.inscricoes[0].documentos).toBeNull();
  });

  it('reuses the effective-window primitive per etapa tipo and flags open/next', async () => {
    candidaturaRepo.find.mockResolvedValue([candidatura()]);
    etapaRepo.find.mockResolvedValue([
      etapa({
        id: 1,
        tipo: TipoEtapaCronograma.INSCRICAO,
        nome_exibido: 'Inscrição',
        data_inicio: new Date('2026-03-01T00:00:00'),
        data_fim: new Date('2026-03-10T23:59:00'),
      }),
      etapa({
        id: 2,
        tipo: TipoEtapaCronograma.MATRICULA,
        nome_exibido: 'Matrícula',
        data_inicio: new Date('2026-04-01T00:00:00'),
        data_fim: new Date('2026-04-10T23:59:00'),
      }),
    ]);

    const [inscricao] = (await service.listarVigentes(42, AGORA)).inscricoes;

    expect(inscricao.cronograma.janelas.map((j) => j.nome)).toEqual([
      'Inscrição',
      'Matrícula',
    ]);
    expect(inscricao.cronograma.abertas.map((j) => j.nome)).toEqual(['Inscrição']);
    expect(inscricao.cronograma.proxima?.nome).toBe('Matrícula');
    expect(inscricao.proximos_passos.join(' ')).toContain('Matrícula');
  });

  it('surfaces an override-blocked stage that is inside its own dates', async () => {
    candidaturaRepo.find.mockResolvedValue([candidatura()]);
    etapaRepo.find.mockResolvedValue([
      etapa({
        id: 1,
        tipo: TipoEtapaCronograma.RESULTADO_FINAL,
        nome_exibido: 'Resultado Final',
        data_inicio: new Date('2026-03-01T00:00:00'),
        data_fim: new Date('2026-03-30T23:59:00'),
        override: EtapaStatusOverride.BLOQUEADO_MANUALMENTE,
      }),
    ]);

    const [inscricao] = (await service.listarVigentes(42, AGORA)).inscricoes;

    expect(inscricao.cronograma.abertas).toEqual([]);
    expect(inscricao.cronograma.suspensas.map((j) => j.nome)).toEqual([
      'Resultado Final',
    ]);
    // Não pode sumir da resposta: o candidato precisa saber que está suspensa.
    expect(inscricao.proximos_passos.join(' ')).toContain('suspensa');
  });

  it('loads the edital cronograma once for two candidaturas on the same edital', async () => {
    candidaturaRepo.find.mockResolvedValue([
      candidatura({ id: 7, id_edital: 10 }),
      candidatura({ id: 8, id_edital: 10 }),
    ]);

    await service.listarVigentes(42, AGORA);

    expect(etapaRepo.find).toHaveBeenCalledTimes(1);
  });

  it('says so explicitly when there is nothing left to do', async () => {
    candidaturaRepo.find.mockResolvedValue([candidatura()]);
    documentosService.listReutilizaveis.mockResolvedValue({
      configurado: true,
      pode_upload: true,
      uploads_ocultos: false,
      entrega: null,
      exigencias: [
        {
          id_tipo_documento: 1,
          nome: 'RG',
          id_tipo_base: 1,
          fase: 'INSCRICAO',
          obrigatorio: true,
          match: { id_documento_conta: 9, nome_arquivo: 'rg.pdf' },
        },
      ],
    });

    const [inscricao] = (await service.listarVigentes(42, AGORA)).inscricoes;

    expect(inscricao.documentos?.total_pendentes).toBe(0);
    expect(inscricao.proximos_passos.join(' ')).toContain(
      'Nenhum documento pendente',
    );
  });

  it('composes the markdown answer from the same facts', async () => {
    candidaturaRepo.find.mockResolvedValue([candidatura()]);
    documentosService.listReutilizaveis.mockResolvedValue(checklistComPendencia);

    const res = await service.listarVigentes(42, AGORA);

    expect(res.resposta).toContain(
      '**Inscrição PSI-2026-0007 — edital 001/2026 (status: inscrição recebida)**',
    );
    expect(res.resposta).toContain('- Você tem 1 documento(s) pendente(s)');
    expect(res.resposta).toContain('- Envie os documentos pelo app');
  });

  it('tells the candidate plainly when nothing is in progress', async () => {
    candidaturaRepo.find.mockResolvedValue([
      candidatura({ status: StatusCandidatura.REPROVADO }),
    ]);

    const res = await service.listarVigentes(42, AGORA);

    expect(res.inscricoes).toEqual([]);
    expect(res.resposta).toContain('nenhuma inscrição em andamento');
  });

  it('stamps gerado_em with the injected clock', async () => {
    candidaturaRepo.find.mockResolvedValue([]);
    const res = await service.listarVigentes(42, AGORA);
    expect(res.gerado_em).toBe(AGORA.toISOString());
  });
});
