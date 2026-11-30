import { StatusCandidatura } from '@repo/types';

/**
 * Definição canônica de "candidatura vigente": ainda percorre o funil do edital.
 *
 * Existe porque o repositório tinha quatro agrupamentos de status que
 * discordavam entre si. Estes dois eram idênticos e agora derivam daqui:
 * `STATUS_CANDIDATURA_ATIVOS` (assistant.service) e `STATUS_COORTE_ATIVA`
 * (notificacoes-audience.util). Os outros dois medem outra coisa e continuam
 * separados: `STATUS_CONVOCADO` (dashboard — conta `matriculado` à parte) e
 * `isTerminalCandidaturaStatus` (app do candidato).
 *
 * Divergência conhecida e deliberada: `aprovado` é vigente aqui e **terminal**
 * no app (o card da inscrição vai para "anteriores"), porque o aprovado ainda
 * tem a etapa de matrícula pela frente. `matriculado` encerra o processo e fica
 * fora dos dois.
 */
export const STATUS_FUNIL_ATIVO: StatusCandidatura[] = [
  StatusCandidatura.INSCRICAO_RECEBIDA,
  StatusCandidatura.PRE_SELECIONADO,
  StatusCandidatura.ANALISE_DOCUMENTAL,
  StatusCandidatura.APROVADO,
];

const FUNIL_ATIVO = new Set<string>(STATUS_FUNIL_ATIVO);

/** `true` quando o status ainda participa do funil (ver STATUS_FUNIL_ATIVO). */
export function isStatusFunilAtivo(status: StatusCandidatura | string): boolean {
  return FUNIL_ATIVO.has(String(status));
}

/** Rótulos PT-BR para leitura humana (assistente/API), não para UI do app. */
export const STATUS_CANDIDATURA_LABEL_PT: Record<string, string> = {
  [StatusCandidatura.INSCRICAO_RECEBIDA]: 'inscrição recebida',
  [StatusCandidatura.PRE_SELECIONADO]: 'pré-selecionado',
  [StatusCandidatura.ANALISE_DOCUMENTAL]: 'em análise documental',
  [StatusCandidatura.APROVADO]: 'aprovado',
  [StatusCandidatura.REPROVADO]: 'reprovado',
  [StatusCandidatura.CANCELADA]: 'cancelada',
  [StatusCandidatura.DESCLASSIFICADA]: 'desclassificada',
  [StatusCandidatura.MATRICULADO]: 'matriculado',
};

export function labelStatusCandidatura(status: StatusCandidatura | string): string {
  return STATUS_CANDIDATURA_LABEL_PT[String(status)] ?? String(status);
}
