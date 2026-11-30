import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Candidatura } from './entities/candidatura.entity';
import { CronogramaEtapa } from '../cronograma/entities/cronograma-etapa.entity';
import { DocumentosService } from '../documentos/documentos.service';
import { isStatusFunilAtivo } from './candidatura-status.util';
import {
  ChecklistVigencia,
  EtapaVigencia,
  InscricaoVigente,
  montarInscricaoVigente,
  textoProximosPassos,
} from './inscricao-vigente.util';

export type InscricoesVigentesResponse = {
  gerado_em: string;
  inscricoes: InscricaoVigente[];
  /**
   * Mesmos fatos, já em texto markdown PT-BR. O assistente e o app consomem
   * esta forma para não reimplementar pluralização e formatação de data.
   */
  resposta: string;
};

/**
 * Fatos canônicos das inscrições vigentes de um candidato.
 *
 * É a fonte única do read model usado por `GET /me/inscricoes/vigentes` (e, por
 * extensão, pela resposta determinística do assistente). Reaproveita as
 * primitivas existentes em vez de reimplementar regra: `getJanelaPorTipoEfetiva`
 * para as janelas do cronograma e `DocumentosService.listReutilizaveis` para o
 * checklist de documentos.
 *
 * Escopo deliberado: nada de dados pessoais é indexado no RAG (a busca do
 * pgvector é global, topK sem filtro de usuário), então este read model é
 * montado por requisição e nunca vai para o índice.
 */
@Injectable()
export class MeInscricoesService {
  private readonly logger = new Logger(MeInscricoesService.name);

  constructor(
    @InjectRepository(Candidatura)
    private readonly candidaturaRepo: Repository<Candidatura>,
    @InjectRepository(CronogramaEtapa)
    private readonly etapaRepo: Repository<CronogramaEtapa>,
    private readonly documentosService: DocumentosService,
  ) {}

  async listarVigentes(
    idUsuario: number,
    now: Date = new Date(),
  ): Promise<InscricoesVigentesResponse> {
    if (!Number.isFinite(idUsuario) || idUsuario <= 0) {
      throw new BadRequestException('usuário inválido');
    }

    const candidaturas = await this.candidaturaRepo.find({
      where: { id_usuario: idUsuario },
      relations: { oferta: { edital: true, curso: true, campus: true } },
      order: { id: 'ASC' },
    });

    const etapasCache = new Map<number, EtapaVigencia[]>();
    const inscricoes: InscricaoVigente[] = [];

    for (const candidatura of candidaturas) {
      if (!isStatusFunilAtivo(candidatura.status)) continue;
      inscricoes.push(
        montarInscricaoVigente({
          candidatura,
          etapas: await this.loadEtapas(candidatura.id_edital, etapasCache),
          checklist: await this.loadChecklist(candidatura.id, idUsuario),
          now,
        }),
      );
    }

    return {
      gerado_em: now.toISOString(),
      inscricoes,
      resposta: textoProximosPassos(inscricoes),
    };
  }

  /** Etapas do edital, cacheadas: várias candidaturas compartilham o edital. */
  private async loadEtapas(
    idEdital: number,
    cache: Map<number, EtapaVigencia[]>,
  ): Promise<EtapaVigencia[]> {
    const cached = cache.get(idEdital);
    if (cached) return cached;
    const etapas = await this.etapaRepo.find({
      where: { id_edital: idEdital },
      order: { ordem: 'ASC', id: 'ASC' },
    });
    cache.set(idEdital, etapas);
    return etapas;
  }

  /**
   * Checklist de documentos da candidatura. Uma falha aqui (ex.: exigência mal
   * configurada no edital) não pode derrubar a lista inteira: registra e segue
   * com `null`, e o read model omite o bloco de documentos.
   */
  private async loadChecklist(
    idCandidatura: number,
    idUsuario: number,
  ): Promise<ChecklistVigencia | null> {
    try {
      return await this.documentosService.listReutilizaveis(
        idCandidatura,
        idUsuario,
      );
    } catch (err) {
      this.logger.warn(
        `[me-inscricoes] checklist indisponível candidatura=${idCandidatura}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }
}
