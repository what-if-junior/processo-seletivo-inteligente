import { StatusCandidatura, TipoEtapaCronograma } from '@repo/types';
import {
  CronogramaEtapaLike,
  TIPO_ETAPA_DEFAULT_NOME,
  getJanelaPorTipoEfetiva,
  toDate,
} from '../cronograma/cronograma-validation.util';
import { labelStatusCandidatura } from './candidatura-status.util';

/**
 * Read model "inscrição vigente": os fatos canônicos de uma candidatura que
 * ainda percorre o funil, montados a partir das primitivas que já existiam
 * (`getJanelaPorTipoEfetiva` para as janelas do cronograma e o checklist de
 * `DocumentosService.listReutilizaveis`).
 *
 * Fica em util puro, sem DI, por dois motivos:
 *  - o assistente (`AssistantService`) e o endpoint `GET /me/inscricoes/vigentes`
 *    precisam exatamente dos mesmos fatos, e
 *  - `AssistantModule` não pode importar `CandidaturasModule` sem fechar um
 *    ciclo (`Assistant → Candidaturas → Cronograma → Assistant`).
 *
 * O checklist entra como parâmetro opcional: o assistente não tem acesso ao
 * `DocumentosService` (mesmo ciclo), então passa `null` e a resposta sai sem o
 * bloco de documentos — o endpoint carrega e informa.
 */

/** Etapa do cronograma, como o `CronogramaEtapa` entrega. */
export type EtapaVigencia = CronogramaEtapaLike & {
  nome_exibido?: string | null;
};

/** Entrada estrutural: satisfeita por `Candidatura` + relações carregadas. */
export type CandidaturaVigencia = {
  id: number;
  protocolo?: string | null;
  status: StatusCandidatura | string;
  data_inscricao: string | Date;
  tipo_vaga?: string | null;
  id_edital: number;
  oferta?: {
    id?: number;
    curso?: { nome?: string | null } | null;
    campus?: { nome?: string | null } | null;
    edital?: { id?: number; numero_ano?: string | null } | null;
  } | null;
};

/** Entrada estrutural: satisfeita por `ChecklistDocumentosResponse`. */
export type ChecklistVigencia = {
  configurado: boolean;
  pode_upload: boolean;
  uploads_ocultos: boolean;
  exigencias: Array<{
    nome: string;
    fase: string;
    obrigatorio: boolean;
    match: unknown;
  }>;
};

export type JanelaVigencia = {
  tipo: TipoEtapaCronograma;
  nome: string;
  aberta: boolean;
  data_inicio: string;
  data_fim: string;
};

export type DocumentoPendenteVigencia = {
  nome: string;
  fase: string;
  obrigatorio: boolean;
};

export type DocumentosVigencia = {
  configurado: boolean;
  pode_upload: boolean;
  uploads_ocultos: boolean;
  pendentes: DocumentoPendenteVigencia[];
  total_pendentes: number;
  total_obrigatorios_pendentes: number;
  /** Total de exigências do edital, para distinguir "completo" de "sem exigência". */
  total_exigencias: number;
};

export type InscricaoVigente = {
  id: number;
  protocolo: string | null;
  status: string;
  status_label: string;
  data_inscricao: string | Date;
  tipo_vaga: string | null;
  edital: { id: number; numero_ano: string | null } | null;
  oferta: { id: number | null; curso: string | null; campus: string | null } | null;
  cronograma: {
    janelas: JanelaVigencia[];
    abertas: JanelaVigencia[];
    /** Dentro do período mas fechadas por `BLOQUEADO_MANUALMENTE`. */
    suspensas: JanelaVigencia[];
    proxima: JanelaVigencia | null;
  };
  /** `null` quando o chamador não carregou o checklist (caminho do assistente). */
  documentos: DocumentosVigencia | null;
  /** Frases PT-BR prontas para o candidato. */
  proximos_passos: string[];
};

/**
 * Data no fuso local do processo — as colunas são `timestamp` sem time zone, e o
 * driver as lê como hora local. Usar getUTC* deslocaria o dia em fusos != UTC.
 */
function formatDataBr(value: Date | string): string {
  if (value instanceof Date) {
    const dd = String(value.getDate()).padStart(2, '0');
    const mm = String(value.getMonth() + 1).padStart(2, '0');
    return `${dd}/${mm}/${value.getFullYear()}`;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(value);
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function nomeEtapa(etapa: EtapaVigencia): string {
  const exibido = etapa.nome_exibido?.trim();
  if (exibido) return exibido;
  return TIPO_ETAPA_DEFAULT_NOME[etapa.tipo as TipoEtapaCronograma] ?? String(etapa.tipo);
}

/**
 * Uma janela por tipo presente no cronograma, reaproveitando
 * `getJanelaPorTipoEfetiva` — inclusive a regra dele de "primeira linha por
 * id vence" quando o edital tem etapas duplicadas do mesmo tipo.
 */
export function montarJanelas(
  etapas: EtapaVigencia[],
  now: Date = new Date(),
): JanelaVigencia[] {
  const tipos = [...new Set(etapas.map((e) => e.tipo))] as TipoEtapaCronograma[];
  return tipos
    .map((tipo) => {
      const { aberta, etapa } = getJanelaPorTipoEfetiva(etapas, tipo, now);
      if (!etapa) return null;
      return {
        tipo,
        nome: nomeEtapa(etapa as EtapaVigencia),
        aberta,
        data_inicio: toIso(etapa.data_inicio),
        data_fim: toIso(etapa.data_fim),
      };
    })
    .filter((j): j is JanelaVigencia => j != null)
    .sort((a, b) => a.data_inicio.localeCompare(b.data_inicio));
}

export function montarDocumentos(
  checklist: ChecklistVigencia | null,
): DocumentosVigencia | null {
  if (!checklist) return null;
  const pendentes = checklist.exigencias
    .filter((e) => e.match == null)
    .map((e) => ({ nome: e.nome, fase: String(e.fase), obrigatorio: e.obrigatorio }));
  return {
    configurado: checklist.configurado,
    pode_upload: checklist.pode_upload,
    uploads_ocultos: checklist.uploads_ocultos,
    pendentes,
    total_pendentes: pendentes.length,
    total_obrigatorios_pendentes: pendentes.filter((d) => d.obrigatorio).length,
    total_exigencias: checklist.exigencias.length,
  };
}

/** `now` cai dentro das datas da janela (independente do override). */
function dentroDoPeriodo(janela: JanelaVigencia, now: Date): boolean {
  return (
    toDate(janela.data_inicio).getTime() <= now.getTime() &&
    now.getTime() <= toDate(janela.data_fim).getTime()
  );
}

/**
 * Próximos passos como frases soltas, para o candidato e para o prompt do
 * assistente. Cobre só os dois sinais acordados para a v1: pendências
 * documentais e as janelas do cronograma. Não avalia elegibilidade de
 * recurso/contestação (`contestacoes-eligibility.util.ts`) — fica para a v2.
 */
export function resumirProximosPassos(input: {
  status: StatusCandidatura | string;
  janelas: JanelaVigencia[];
  documentos: DocumentosVigencia | null;
  now?: Date;
  /** Limite de nomes de documentos citados antes de resumir com "e outros". */
  maxDocumentosCitados?: number;
}): string[] {
  const now = input.now ?? new Date();
  const max = input.maxDocumentosCitados ?? 3;
  const passos: string[] = [];

  const docs = input.documentos;
  if (docs) {
    if (!docs.configurado) {
      passos.push(
        'A entrega de documentos deste edital ainda não foi configurada pelo IFB.',
      );
    } else if (docs.total_pendentes > 0) {
      const nomes = docs.pendentes.slice(0, max).map((d) => d.nome);
      const restantes = docs.total_pendentes - nomes.length;
      const lista = restantes > 0 ? `${nomes.join(', ')} e outros ${restantes}` : nomes.join(', ');
      const obrigatorios =
        docs.total_obrigatorios_pendentes > 0
          ? ` (${docs.total_obrigatorios_pendentes} obrigatório(s))`
          : '';
      passos.push(
        `Você tem ${docs.total_pendentes} documento(s) pendente(s)${obrigatorios}: ${lista}.`,
      );
      if (docs.uploads_ocultos) {
        passos.push(
          'A entrega deste edital é presencial — confira local, endereço e horário no app.',
        );
      } else if (docs.pode_upload) {
        passos.push('Envie os documentos pelo app, na tela de Documentos.');
      }
    } else if (docs.total_exigencias > 0) {
      passos.push('Nenhum documento pendente: seu checklist está completo.');
    }
  }

  const abertas = input.janelas.filter((j) => j.aberta);
  for (const janela of abertas) {
    passos.push(
      `A etapa "${janela.nome}" está aberta até ${formatDataBr(janela.data_fim)}.`,
    );
  }

  // Dentro do período mas fechada por override: sem isto a etapa sumiria da
  // resposta e o candidato ficaria sem saber por que não consegue agir.
  for (const janela of input.janelas.filter(
    (j) => !j.aberta && dentroDoPeriodo(j, now),
  )) {
    passos.push(
      `A etapa "${janela.nome}" está suspensa no momento (previsão: ${formatDataBr(janela.data_fim)}).`,
    );
  }

  const proxima = input.janelas.find((j) => toDate(j.data_inicio).getTime() > now.getTime());
  if (proxima) {
    passos.push(
      `Próxima etapa: "${proxima.nome}", de ${formatDataBr(proxima.data_inicio)} a ${formatDataBr(proxima.data_fim)}.`,
    );
  }

  if (passos.length === 0) {
    passos.push(
      'Não há pendências nem etapas futuras registradas para este edital.',
    );
  }
  return passos;
}

export function montarInscricaoVigente(input: {
  candidatura: CandidaturaVigencia;
  etapas: EtapaVigencia[];
  checklist: ChecklistVigencia | null;
  now?: Date;
}): InscricaoVigente {
  const now = input.now ?? new Date();
  const { candidatura } = input;
  const janelas = montarJanelas(input.etapas, now);
  const documentos = montarDocumentos(input.checklist);
  const edital = candidatura.oferta?.edital;

  return {
    id: candidatura.id,
    protocolo: candidatura.protocolo ?? null,
    status: String(candidatura.status),
    status_label: labelStatusCandidatura(candidatura.status),
    data_inscricao: candidatura.data_inscricao,
    tipo_vaga: candidatura.tipo_vaga ?? null,
    edital: edital
      ? { id: Number(edital.id ?? candidatura.id_edital), numero_ano: edital.numero_ano ?? null }
      : { id: candidatura.id_edital, numero_ano: null },
    oferta: candidatura.oferta
      ? {
          id: candidatura.oferta.id ?? null,
          curso: candidatura.oferta.curso?.nome ?? null,
          campus: candidatura.oferta.campus?.nome ?? null,
        }
      : null,
    cronograma: {
      janelas,
      abertas: janelas.filter((j) => j.aberta),
      suspensas: janelas.filter((j) => !j.aberta && dentroDoPeriodo(j, now)),
      proxima:
        janelas.find((j) => toDate(j.data_inicio).getTime() > now.getTime()) ?? null,
    },
    documentos,
    proximos_passos: resumirProximosPassos({
      status: candidatura.status,
      janelas,
      documentos,
      now,
    }),
  };
}

/** Texto corrido (PT-BR) com os próximos passos de todas as inscrições vigentes. */
export function textoProximosPassos(inscricoes: InscricaoVigente[]): string {
  if (inscricoes.length === 0) {
    return 'Você não tem nenhuma inscrição em andamento no momento.';
  }
  const blocos = inscricoes.map((i) => {
    const cabecalho = `Inscrição ${i.protocolo ?? `#${i.id}`} — edital ${i.edital?.numero_ano ?? '—'} (status: ${i.status_label})`;
    const linhas = i.proximos_passos.map((p) => `- ${p}`).join('\n');
    return `**${cabecalho}**\n${linhas}`;
  });
  return blocos.join('\n\n');
}
