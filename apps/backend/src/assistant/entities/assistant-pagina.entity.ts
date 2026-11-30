import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * Conteúdo de ajuda do app do candidato (REQ-7.x), indexado no índice RAG.
 *
 * Uma linha por tela/fluxo do PWA. `conteudo` é escrito para o chatbot: nomeia
 * os rótulos reais da interface (abas, botões) e os passos do usuário, para o
 * agente conseguir responder "como faço minha inscrição?" sem inventar UI.
 *
 * Criada por `database/27_w34_assistant_paginas.sql`, que já semeia as linhas
 * iniciais. O texto é versionado: um edital aplicado nunca roda de novo, então
 * corrigir a redação exige uma nova migration (o sync reindexa sozinho depois).
 */
@Entity('AssistantPaginas')
export class AssistantPagina {
  /** Identificador estável da tela; compõe o `source_id` (`pagina-<slug>`). */
  @PrimaryColumn({ length: 80 })
  slug: string;

  @Column({ length: 255 })
  titulo: string;

  /** Rota do app usada como `source_url` na citação das respostas. */
  @Column({ length: 255 })
  rota: string;

  @Column({ type: 'text' })
  conteudo: string;

  @Column({ type: 'int', default: 0 })
  ordem: number;

  /** Quando false, o documento é removido do índice no próximo sync. */
  @Column({ type: 'boolean', default: true })
  ativo: boolean;

  @CreateDateColumn({ type: 'timestamp' })
  criado_em: Date;

  @UpdateDateColumn({ type: 'timestamp' })
  atualizado_em: Date;
}
