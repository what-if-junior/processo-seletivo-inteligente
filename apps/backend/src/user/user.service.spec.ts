import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { UserService } from './user.service';
import { User } from './entities/user.entity';

describe('UserService', () => {
  let service: UserService;
  let save: jest.Mock;
  let findOne: jest.Mock;

  beforeEach(async () => {
    save = jest.fn();
    findOne = jest.fn();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        {
          provide: getRepositoryToken(User),
          useValue: {
            create: jest.fn(),
            save,
            findOne,
            find: jest.fn(),
            update: jest.fn(),
            delete: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<UserService>(UserService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('updates the existing endereco in place (preserves id/id_usuario)', async () => {
    const existingEndereco = {
      id: 7,
      id_usuario: 10,
      estado: 'DF',
      cidade: 'Brasilia',
      CEP: '01000-000',
      logradouro: 'SQN 1',
      bairro: 'Asa Norte',
      numero_residencia: '2',
      complemento: null,
    };
    const user = {
      id: 10,
      nome_completo: 'João',
      email: 'joao@teste.com',
      CPF: '00000000012',
      data_nascimento: '2000-01-01',
      telefone: '99999999999',
      enderecos: [existingEndereco],
    } as unknown as User;

    findOne.mockResolvedValue(user);
    save.mockImplementation(async (u: User) => u);

    await service.update(10, {
      endereco: {
        estado: 'GO',
        cidade: 'Goiânia',
        CEP: '74000-000',
        logradouro: 'Rua A',
        bairro: 'Centro',
        numero_residencia: '10',
      },
    });

    // Same object mutated in place — no orphan INSERT with id_usuario NULL.
    expect(existingEndereco.estado).toBe('GO');
    expect(existingEndereco.cidade).toBe('Goiânia');
    expect(existingEndereco.id).toBe(7);
    expect(existingEndereco.id_usuario).toBe(10);
  });

  it('sets id_usuario when creating a new endereco', async () => {
    const user = {
      id: 10,
      nome_completo: 'João',
      email: 'joao@teste.com',
      CPF: '00000000012',
      data_nascimento: '2000-01-01',
      telefone: '99999999999',
      enderecos: [],
    } as unknown as User;

    findOne.mockResolvedValue(user);
    save.mockImplementation(async (u: User) => u);

    await service.update(10, {
      endereco: {
        estado: 'DF',
        cidade: 'Brasilia',
        CEP: '01000-000',
        logradouro: 'SQN 1',
        bairro: 'Asa Norte',
        numero_residencia: '2',
      },
    });

    expect(user.enderecos?.[0]).toMatchObject({
      estado: 'DF',
      id_usuario: 10,
    });
  });
});
