import { StatusCandidatura } from '@repo/types';
import { STATUS_FUNIL_ATIVO } from '../candidaturas/candidatura-status.util';

/**
 * Candidaturas that still participate in the edital funnel (notify cohort).
 * Same definition as the assistant's chat context — sourced from
 * `STATUS_FUNIL_ATIVO` so the two cannot drift apart.
 */
export const STATUS_COORTE_ATIVA: StatusCandidatura[] = [...STATUS_FUNIL_ATIVO];

/** Cohort for matrícula due reminders (approved / pré-selecionados). */
export const STATUS_COORTE_MATRICULA: StatusCandidatura[] = [
  StatusCandidatura.APROVADO,
  StatusCandidatura.PRE_SELECIONADO,
];

export function renderTemplate(
  template: string,
  vars: Record<string, string>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => vars[key] ?? '');
}

export function buildDisparoChave(
  idLembrete: number,
  idEtapa: number,
  idUsuario: number,
  windowIso: string,
): string {
  return `${idLembrete}:${idEtapa}:${idUsuario}:${windowIso}`;
}
