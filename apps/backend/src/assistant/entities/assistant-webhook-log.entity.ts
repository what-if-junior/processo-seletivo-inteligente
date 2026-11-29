import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * W34 — log de chamadas do backend aos webhooks n8n (chat, kb-ingest, e-mail).
 *
 * Registra cada tentativa (sucesso, HTTP não-2xx, timeout, erro de rede) para
 * que a operação consiga diagnosticar falhas sem depender dos logs do container.
 * Escrita best-effort: nunca deve quebrar a chamada original.
 */
@Entity('AssistantWebhookLogs')
export class AssistantWebhookLog {
  @PrimaryGeneratedColumn({ type: 'int' })
  id: number;

  /** Identificador lógico do webhook: chat | kb-ingest | ingest-legado | email. */
  @Column({ type: 'varchar', length: 32 })
  webhook: string;

  /** URL chamada (sem credenciais — Basic Auth vai no header). */
  @Column({ type: 'text' })
  url: string;

  /** Método HTTP usado. */
  @Column({ type: 'varchar', length: 8, default: 'POST' })
  metodo: string;

  /** true quando a chamada retornou 2xx. */
  @Column({ type: 'boolean', default: false })
  ok: boolean;

  /** Status HTTP; NULL em timeout/erro de rede. */
  @Column({ type: 'int', nullable: true })
  http_code?: number | null;

  /** Duração da chamada em milissegundos. */
  @Column({ type: 'int', nullable: true })
  duracao_ms?: number | null;

  /** Detalhe do erro (timeout, ECONNREFUSED, HTTP 500, config ausente). */
  @Column({ type: 'text', nullable: true })
  erro?: string | null;

  @CreateDateColumn({ type: 'timestamp' })
  criado_em: Date;
}
