import { Test, TestingModule } from '@nestjs/testing';
import { CandidaturasController } from './candidaturas.controller';
import { CandidaturasService } from './candidaturas.service';
import { SocioeconomicoService } from '../socioeconomico/socioeconomico.service';
import { TipoVagaCandidatura } from '@repo/types';

describe('CandidaturasController', () => {
  let controller: CandidaturasController;
  const service = {
    findAll: jest.fn(),
    findByUsuario: jest.fn(),
    findByProtocolo: jest.fn(),
    findOne: jest.fn(),
    create: jest.fn(),
    cancel: jest.fn(),
    updateTipoVaga: jest.fn(),
  };
  const socioService = {
    findByCandidatura: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [CandidaturasController],
      providers: [
        { provide: CandidaturasService, useValue: service },
        { provide: SocioeconomicoService, useValue: socioService },
      ],
    }).compile();
    controller = module.get(CandidaturasController);
  });

  it('lists by usuario query when it is the candidate own id', async () => {
    service.findByUsuario.mockResolvedValue([]);
    await controller.findAll(
      { user: { sub: 3, role: 'candidato' } } as never,
      '3',
    );
    expect(service.findByUsuario).toHaveBeenCalledWith(3);
  });

  it('forbids ?usuario= pointing at another candidate (IDOR guard)', async () => {
    await expect(
      controller.findAll(
        { user: { sub: 1, role: 'candidato' } } as never,
        '3',
      ),
    ).rejects.toThrow('Acesso restrito ao próprio usuário');
    expect(service.findByUsuario).not.toHaveBeenCalled();
  });

  it('allows ?usuario= for any id when the caller is a gestor', async () => {
    service.findByUsuario.mockResolvedValue([]);
    await controller.findAll(
      { user: { sub: 2, role: 'gestor' } } as never,
      '3',
    );
    expect(service.findByUsuario).toHaveBeenCalledWith(3);
  });

  it('forbids a non-numeric ?usuario= for candidates', async () => {
    await expect(
      controller.findAll(
        { user: { sub: 1, role: 'candidato' } } as never,
        'abc',
      ),
    ).rejects.toThrow('Acesso restrito ao próprio usuário');
    expect(service.findByUsuario).not.toHaveBeenCalled();
  });

  it('forbids unfiltered list for candidate JWT', async () => {
    await expect(
      controller.findAll({ user: { sub: 1, role: 'candidato' } } as never),
    ).rejects.toThrow('Acesso restrito a gestores');
    expect(service.findAll).not.toHaveBeenCalled();
  });

  it('allows unfiltered list for gestor JWT', async () => {
    service.findAll.mockResolvedValue([]);
    await controller.findAll({ user: { sub: 2, role: 'gestor' } } as never);
    expect(service.findAll).toHaveBeenCalled();
  });

  it('allows protocolo query for gestor JWT', async () => {
    service.findByProtocolo.mockResolvedValue(null);
    await controller.findAll(
      { user: { sub: 2, role: 'gestor' } } as never,
      undefined,
      'PSI-2026-0001',
    );
    expect(service.findByProtocolo).toHaveBeenCalledWith('PSI-2026-0001');
  });

  it('delegates create', async () => {
    const dto = { id_usuario: 1, id_oferta: 2, id_edital: 3 };
    service.create.mockResolvedValue({ id: 1 });
    await controller.create(dto);
    expect(service.create).toHaveBeenCalledWith(dto);
  });

  it('delegates cancel', async () => {
    service.cancel.mockResolvedValue({ id: 9, status: 'cancelada' });
    await controller.cancel(9);
    expect(service.cancel).toHaveBeenCalledWith(9);
  });

  it('delegates socioeconomico get', async () => {
    socioService.findByCandidatura.mockResolvedValue({ ativo: null });
    await controller.getSocioeconomico(7);
    expect(socioService.findByCandidatura).toHaveBeenCalledWith(7);
  });

  it('delegates tipo-vaga patch', async () => {
    const dto = {
      tipo_vaga: TipoVagaCandidatura.BAIXA_RENDA,
      socioeconomico: { id_faixa: 1, numero_pessoas: 2 },
    };
    service.updateTipoVaga.mockResolvedValue({ id: 4 });
    await controller.updateTipoVaga(4, dto);
    expect(service.updateTipoVaga).toHaveBeenCalledWith(4, dto);
  });
});
