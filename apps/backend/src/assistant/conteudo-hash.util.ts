import { createHash } from 'node:crypto';

/**
 * Hash do texto **exatamente como ele é indexado**.
 *
 * É o sinal de "documento desatualizado" do sync de páginas/FAQ/cursos: o
 * workflow grava o valor nos metadados de cada chunk
 * (`conteudo_hash`), o backend compara com o hash do texto atual no banco e
 * reindexa só o que mudou.
 *
 * Regra: hashear o texto indexado, nunca o envelope da requisição. `source_url`
 * e outros campos voláteis mudariam o hash sem mudar o que o agente lê — e o
 * ciclo de 15 minutos reembutiria tudo para sempre.
 */
export function conteudoHash(texto: string): string {
  return createHash('sha256').update(texto, 'utf8').digest('hex');
}
