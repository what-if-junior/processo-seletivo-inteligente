import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AssistantWebhookLog } from './entities/assistant-webhook-log.entity';

/** Identificadores lógicos dos webhooks n8n usados pelo backend. */
export type N8nWebhook = 'chat' | 'kb-ingest' | 'ingest-legado' | 'email';

/** Orçamentos de timeout por webhook (ms). */
export const N8N_TIMEOUTS_MS: Record<N8nWebhook, number> = {
  chat: 30_000,
  'kb-ingest': 120_000,
  'ingest-legado': 30_000,
  email: 30_000,
};

/** Resultado normalizado de uma chamada a webhook n8n. */
export interface N8nCallResult {
  ok: boolean;
  status?: number;
  /** Corpo JSON já parseado (quando aplicável). */
  json?: unknown;
  /** Descrição do erro quando `ok` é false. */
  erro?: string;
  duracaoMs: number;
}

/** Opções de uma chamada. */
export interface N8nCallOptions {
  webhook: N8nWebhook;
  url: string;
  body: BodyInit;
  /** Headers extras (ex.: Content-Type). Authorization é adicionado aqui. */
  headers?: Record<string, string>;
  /** Sobrescreve o timeout padrão do webhook. */
  timeoutMs?: number;
  /** Quando false, não grava em AssistantWebhookLogs (ex.: chamadas de teste). */
  log?: boolean;
}

/**
 * Cliente HTTP único para os webhooks n8n.
 *
 * Centraliza três comportamentos que antes estavam duplicados (e ausentes):
 * - **Timeout** por chamada via `AbortSignal.timeout`, para que um n8n travado
 *   não bloqueie a thread do backend.
 * - **Basic Auth** compartilhado (`N8N_USER` / `N8N_PASSWORD`).
 * - **Log best-effort** em `AssistantWebhookLogs` — nunca quebra a chamada.
 */
@Injectable()
export class N8nWebhookClient {
  private readonly logger = new Logger(N8nWebhookClient.name);

  constructor(
    private readonly configService: ConfigService,
    @InjectRepository(AssistantWebhookLog)
    private readonly logRepo: Repository<AssistantWebhookLog>,
  ) {}

  /** Monta o header Authorization a partir de N8N_USER/N8N_PASSWORD. */
  basicAuthHeader(): string | null {
    const user = this.configService.get<string>('N8N_USER');
    const pass = this.configService.get<string>('N8N_PASSWORD');
    if (!user || !pass) return null;
    return 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
  }

  /** true quando as credenciais Basic Auth estão configuradas. */
  hasCredentials(): boolean {
    return this.basicAuthHeader() !== null;
  }

  /**
   * Executa a chamada com timeout, Basic Auth e log best-effort.
   * Nunca lança: falhas viram `{ ok: false, erro }`.
   */
  async call(opts: N8nCallOptions): Promise<N8nCallResult> {
    const timeoutMs = opts.timeoutMs ?? N8N_TIMEOUTS_MS[opts.webhook];
    const inicio = Date.now();

    const auth = this.basicAuthHeader();
    if (!auth) {
      const erro = 'credenciais Basic Auth ausentes (N8N_USER/N8N_PASSWORD)';
      const duracaoMs = Date.now() - inicio;
      await this.record(opts, false, null, duracaoMs, erro);
      return { ok: false, erro, duracaoMs };
    }

    const headers: Record<string, string> = {
      ...(opts.headers ?? {}),
      Authorization: auth,
    };

    try {
      const res = await globalThis.fetch(opts.url, {
        method: 'POST',
        headers,
        body: opts.body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const duracaoMs = Date.now() - inicio;

      if (!res.ok) {
        const erro = `HTTP ${res.status}`;
        await this.record(opts, false, res.status, duracaoMs, erro);
        return { ok: false, status: res.status, erro, duracaoMs };
      }

      let json: unknown;
      const contentType = res.headers.get('content-type') ?? '';
      if (contentType.includes('application/json')) {
        json = await res.json().catch(() => undefined);
      }

      await this.record(opts, true, res.status, duracaoMs, null);
      return { ok: true, status: res.status, json, duracaoMs };
    } catch (err) {
      const duracaoMs = Date.now() - inicio;
      const erro = this.describeError(err, timeoutMs);
      await this.record(opts, false, null, duracaoMs, erro);
      return { ok: false, erro, duracaoMs };
    }
  }

  /** Traduz o erro do fetch em uma mensagem curta e útil. */
  private describeError(err: unknown, timeoutMs: number): string {
    if (err instanceof Error) {
      if (err.name === 'TimeoutError' || err.name === 'AbortError') {
        return `timeout após ${timeoutMs}ms`;
      }
      return err.message;
    }
    return String(err);
  }

  /**
   * Grava a chamada em `AssistantWebhookLogs`. Best-effort: qualquer falha de
   * escrita é apenas logada, nunca propagada.
   */
  private async record(
    opts: N8nCallOptions,
    ok: boolean,
    httpCode: number | null,
    duracaoMs: number,
    erro: string | null,
  ): Promise<void> {
    if (opts.log === false) return;
    try {
      await this.logRepo.save(
        this.logRepo.create({
          webhook: opts.webhook,
          url: opts.url,
          metodo: 'POST',
          ok,
          http_code: httpCode,
          duracao_ms: duracaoMs,
          erro,
        }),
      );
    } catch (err) {
      this.logger.warn(
        `[n8n] falha ao gravar AssistantWebhookLogs (${opts.webhook})`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}
