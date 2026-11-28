import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  forwardRef,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AssistantOperacao, TermosModo } from '@repo/types';
import { Edital } from './entities/edital.entity';
import { EditalArquivo } from './entities/edital-arquivo.entity';
import { CreateEditalDto } from './dto/create-edital.dto';
import { UpdateEditalDto } from './dto/update-edital.dto';
import { EditalArquivoMetaDto } from './dto/edital-arquivo-meta.dto';
import {
  assertNoConflictingTermosChannels,
  assertTermosOneMode,
} from './termos.util';
import { TiposDocumentoBaseService } from '../tipos-documento-base/tipos-documento-base.service';
import { CarrosselService } from '../carrossel/carrossel.service';
import { NotificacoesService } from '../notificacoes/notificacoes.service';
import {
  AssistantService,
  editalSourceId,
} from '../assistant/assistant.service';

const PDF_MAGIC = Buffer.from('%PDF');
const MAX_PDF_BYTES = 15 * 1024 * 1024;

export type EditalArquivoUpload = {
  buffer: Buffer;
  mimetype?: string;
  originalname?: string;
  size?: number;
};

@Injectable()
export class EditaisService {
  constructor(
    @InjectRepository(Edital)
    private readonly editalRepository: Repository<Edital>,
    @InjectRepository(EditalArquivo)
    private readonly arquivoRepository: Repository<EditalArquivo>,
    private readonly tiposDocumentoBaseService: TiposDocumentoBaseService,
    @Inject(forwardRef(() => CarrosselService))
    private readonly carrosselService: CarrosselService,
    @Inject(forwardRef(() => NotificacoesService))
    private readonly notificacoesService: NotificacoesService,
    private readonly assistantService: AssistantService,
  ) {}

  async create(
    dto: CreateEditalDto,
    rawBody?: Record<string, unknown>,
  ): Promise<Edital> {
    if (rawBody) assertNoConflictingTermosChannels(rawBody);
    assertTermosOneMode(dto.termos_modo, dto.termos_valor);

    const publicado = dto.publicado ?? false;
    const inscricoes_abertas = dto.inscricoes_abertas ?? false;
    if (publicado || inscricoes_abertas) {
      throw new BadRequestException(
        'Não é possível publicar ou abrir inscrições sem PDF de edital. Crie o edital, faça POST /editais/:id/arquivos e então publique.',
      );
    }

    const edital = this.editalRepository.create({
      numero_ano: dto.numero_ano,
      metodo_selecao: dto.metodo_selecao,
      merito_tipo: dto.merito_tipo ?? null,
      is_simplificado: dto.is_simplificado ?? false,
      fallback_ac_para_rv: dto.fallback_ac_para_rv ?? false,
      termos_modo: dto.termos_modo,
      termos_valor: dto.termos_valor.trim(),
      link_oficial: dto.link_oficial ?? null,
      publicado: false,
      inscricoes_abertas: false,
    });
    const saved = await this.editalRepository.save(edital);
    // REQ-1.5: inherit account-base doc types (deselectable via tipos_base_ids).
    await this.tiposDocumentoBaseService.inheritIntoEdital(
      saved.id,
      dto.tipos_base_ids,
    );
    return saved;
  }

  async findAll(opts?: {
    publicado?: boolean;
    inscricoes_abertas?: boolean;
  }): Promise<Edital[]> {
    const where: {
      publicado?: boolean;
      inscricoes_abertas?: boolean;
    } = {};
    if (opts?.publicado !== undefined) where.publicado = opts.publicado;
    if (opts?.inscricoes_abertas !== undefined) {
      where.inscricoes_abertas = opts.inscricoes_abertas;
    }
    return this.editalRepository.find({
      where,
      order: { id: 'ASC' },
    });
  }

  /** Catálogo público: só editais publicados. */
  async findAllPublic(opts?: {
    inscricoes_abertas?: boolean;
  }): Promise<Edital[]> {
    return this.findAll({
      publicado: true,
      inscricoes_abertas: opts?.inscricoes_abertas,
    });
  }

  async findOne(id: number): Promise<Edital> {
    const edital = await this.editalRepository.findOne({
      where: { id },
      relations: { ofertas: { curso: true, campus: true } },
    });
    if (!edital) {
      throw new NotFoundException(`Edital com id ${id} não encontrado`);
    }
    return edital;
  }

  /** Detalhe público: rascunhos respondem 404 (não vazam existência). */
  async findOnePublic(id: number): Promise<Edital> {
    const edital = await this.findOne(id);
    if (!edital.publicado) {
      throw new NotFoundException(`Edital com id ${id} não encontrado`);
    }
    return edital;
  }

  async update(
    id: number,
    dto: UpdateEditalDto,
    rawBody?: Record<string, unknown>,
  ): Promise<Edital> {
    if (rawBody) assertNoConflictingTermosChannels(rawBody);

    const edital = await this.findOne(id);

    const nextModo = (dto.termos_modo ?? edital.termos_modo) as TermosModo;
    const nextValor =
      dto.termos_valor !== undefined ? dto.termos_valor : edital.termos_valor;

    if (dto.termos_modo !== undefined || dto.termos_valor !== undefined) {
      assertTermosOneMode(nextModo, nextValor);
    }

    const { notificar_candidatos: notificarCandidatos, ...persistDto } = dto;
    Object.assign(edital, {
      ...persistDto,
      termos_modo: nextModo,
      termos_valor:
        dto.termos_valor !== undefined
          ? String(dto.termos_valor).trim()
          : edital.termos_valor,
    });

    const flagsChanged =
      dto.publicado !== undefined || dto.inscricoes_abertas !== undefined;

    const willPublish =
      edital.publicado === true || edital.inscricoes_abertas === true;
    if (willPublish) {
      assertTermosOneMode(edital.termos_modo, edital.termos_valor);
      const pdfCount = await this.arquivoRepository
        .createQueryBuilder('a')
        .where('a.id_edital = :id', { id })
        .getCount();
      if (pdfCount < 1) {
        throw new BadRequestException(
          'Publicar/abrir inscrições exige ao menos um PDF de edital (POST /editais/:id/arquivos)',
        );
      }
    }

    const saved = await this.editalRepository.save(edital);
    if (flagsChanged) {
      await this.carrosselService.syncAutoForEdital(saved);
    }

    // REQ-7.x: enfileira sincronização RAG quando flags de publicação ou termos mudam.
    const termosChanged =
      dto.termos_modo !== undefined || dto.termos_valor !== undefined;
    if (flagsChanged || termosChanged) {
      await this.enqueueIngestaoBestEffort(
        id,
        'update',
        editalSourceId(saved.numero_ano),
      );
    }

    let notificacao: Awaited<
      ReturnType<NotificacoesService['notifyCohortChange']>
    > = null;
    if (notificarCandidatos) {
      const parts: string[] = [];
      if (dto.publicado !== undefined) {
        parts.push(
          dto.publicado ? 'processo publicado' : 'processo despublicado',
        );
      }
      if (dto.inscricoes_abertas !== undefined) {
        parts.push(
          dto.inscricoes_abertas
            ? 'inscrições abertas'
            : 'inscrições encerradas',
        );
      }
      if (parts.length === 0) {
        parts.push('dados do processo atualizados');
      }
      notificacao = await this.notificacoesService.notifyCohortChange({
        id_edital: saved.id,
        titulo: `Atualização do processo ${saved.numero_ano}`,
        corpo: `Houve alteração no processo seletivo ${saved.numero_ano}: ${parts.join('; ')}.`,
        deep_link: `/inscricoes?edital=${saved.id}`,
      });
    }

    return Object.assign(saved, {
      notificacao_disparo: notificacao
        ? {
            destinatarios: notificacao.destinatarios,
            leituras_criadas: notificacao.leituras_criadas,
            notificacao_id: notificacao.notificacao.id,
          }
        : null,
    });
  }

  async remove(id: number): Promise<void> {
    // Resolve o source_id antes de apagar, para o delete RAG ainda conseguir
    // remover os vetores pelo identificador estável.
    const edital = await this.editalRepository.findOne({ where: { id } });
    const sourceId = edital ? editalSourceId(edital.numero_ano) : null;

    const result = await this.editalRepository.delete(id);
    if (result.affected === 0) {
      throw new NotFoundException(`Edital com id ${id} não encontrado`);
    }
    // REQ-7.x: enfileira remoção do índice RAG (best-effort).
    await this.enqueueIngestaoBestEffort(id, 'delete', sourceId);
  }

  async uploadArquivo(
    editalId: number,
    file: EditalArquivoUpload | undefined,
  ): Promise<EditalArquivoMetaDto> {
    await this.findOne(editalId);

    if (!file?.buffer?.length) {
      throw new BadRequestException(
        'Arquivo PDF obrigatório no campo multipart "arquivo"',
      );
    }
    if ((file.size ?? file.buffer.length) > MAX_PDF_BYTES) {
      throw new BadRequestException(
        `PDF excede o limite de ${MAX_PDF_BYTES} bytes`,
      );
    }
    this.assertPdfBuffer(file.buffer, file.mimetype);

    // FK via JoinColumn relation (scalar id_edital is RelationId / read-only).
    const entity = this.arquivoRepository.create({
      arquivo: file.buffer,
      edital: { id: editalId } as Edital,
    });
    const saved = await this.arquivoRepository.save(entity);
    // REQ-7.x: novo PDF vigente → enfileira ingestão no índice RAG (best-effort).
    const edital = await this.editalRepository.findOne({
      where: { id: editalId },
    });
    await this.enqueueIngestaoBestEffort(
      editalId,
      'insert',
      edital ? editalSourceId(edital.numero_ano) : null,
    );
    const metas = await this.listArquivos(editalId);
    const meta = metas.find((m) => m.id === saved.id);
    if (!meta) {
      throw new NotFoundException('PDF gravado mas não encontrado no histórico');
    }
    return meta;
  }

  async listArquivos(editalId: number): Promise<EditalArquivoMetaDto[]> {
    await this.findOne(editalId);
    const rows = await this.arquivoRepository
      .createQueryBuilder('a')
      .where('a.id_edital = :editalId', { editalId })
      .orderBy('a.criado_em', 'ASC')
      .addOrderBy('a.id', 'ASC')
      .getMany();
    if (rows.length === 0) return [];

    const vigenteId = rows[rows.length - 1].id;
    return rows.map((row) => ({
      id: row.id,
      id_edital: Number(row.id_edital),
      criado_em: row.criado_em,
      vigente: row.id === vigenteId,
    }));
  }

  /** Último PDF inserido = vigente. */
  async getVigenteArquivo(
    editalId: number,
  ): Promise<{ meta: EditalArquivoMetaDto; buffer: Buffer }> {
    await this.findOne(editalId);
    const row = await this.arquivoRepository
      .createQueryBuilder('a')
      .addSelect('a.arquivo')
      .where('a.id_edital = :editalId', { editalId })
      .orderBy('a.criado_em', 'DESC')
      .addOrderBy('a.id', 'DESC')
      .getOne();

    if (!row) {
      throw new NotFoundException(
        `Nenhum PDF de edital para id ${editalId}`,
      );
    }

    return {
      meta: {
        id: row.id,
        id_edital: Number(row.id_edital),
        criado_em: row.criado_em,
        vigente: true,
      },
      buffer: row.arquivo,
    };
  }

  async getArquivoBuffer(
    editalId: number,
    arquivoId: number,
  ): Promise<{ meta: EditalArquivoMetaDto; buffer: Buffer }> {
    const metas = await this.listArquivos(editalId);
    const meta = metas.find((m) => m.id === arquivoId);
    if (!meta) {
      throw new NotFoundException(
        `PDF ${arquivoId} não encontrado no edital ${editalId}`,
      );
    }

    const row = await this.arquivoRepository
      .createQueryBuilder('a')
      .addSelect('a.arquivo')
      .where('a.id = :arquivoId', { arquivoId })
      .andWhere('a.id_edital = :editalId', { editalId })
      .getOne();

    if (!row?.arquivo) {
      throw new NotFoundException(
        `PDF ${arquivoId} não encontrado no edital ${editalId}`,
      );
    }

    return { meta, buffer: row.arquivo };
  }

  /**
   * Enfileira a ingestão RAG sem nunca quebrar a operação do edital:
   * falha na fila é apenas logada (best-effort).
   */
  private async enqueueIngestaoBestEffort(
    editalId: number,
    operacao: AssistantOperacao,
    sourceId?: string | null,
  ): Promise<void> {
    try {
      await this.assistantService.enqueueIngestao(editalId, operacao, sourceId);
    } catch (err) {
      console.warn(
        `[assistant] falha ao enfileirar ingestão edital=${editalId} op=${operacao}`,
        err,
      );
    }
  }

  private assertPdfBuffer(buffer: Buffer, mimetype?: string) {
    const mimeOk =
      !mimetype ||
      mimetype === 'application/pdf' ||
      mimetype === 'application/x-pdf';
    const magicOk = buffer.subarray(0, 4).equals(PDF_MAGIC);
    if (!mimeOk || !magicOk) {
      throw new BadRequestException(
        'Arquivo deve ser PDF válido (Content-Type application/pdf e magic %PDF)',
      );
    }
  }
}
