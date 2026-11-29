import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Estado de configuração de um webhook n8n. */
export interface N8nWebhookConfig {
  /** Variável de ambiente que define a URL. */
  envVar: string;
  /** URL configurada (null quando ausente). */
  url: string | null;
  /** true quando a URL é absoluta e válida. */
  valida: boolean;
  /** Motivo da invalidade, quando houver. */
  problema?: string;
}

/** Diagnóstico completo da configuração n8n do backend. */
export interface N8nConfigDiagnostics {
  credenciais: boolean;
  webhooks: N8nWebhookConfig[];
  avisos: string[];
}

/** Webhooks obrigatórios para o assistente funcionar. */
const WEBHOOKS: Array<{ envVar: string; obrigatorio: boolean }> = [
  { envVar: 'N8N_CHAT_URL', obrigatorio: true },
  { envVar: 'N8N_KB_INGEST_URL', obrigatorio: true },
  { envVar: 'N8N_EMAIL_ENDPOINT', obrigatorio: false },
  { envVar: 'N8N_PPI_ANALYSIS_URL', obrigatorio: false },
];

/**
 * Valida a configuração dos webhooks n8n no boot e expõe o diagnóstico.
 *
 * Nunca lança: o assistente tem fallback de FAQ por design, então uma URL
 * ausente deve gerar um aviso claro — não impedir a aplicação de subir.
 */
@Injectable()
export class N8nConfigCheckService implements OnModuleInit {
  private readonly logger = new Logger(N8nConfigCheckService.name);

  constructor(private readonly configService: ConfigService) {}

  onModuleInit(): void {
    const diag = this.diagnostics();
    if (diag.avisos.length === 0) {
      this.logger.log('[n8n] configuração de webhooks OK');
      return;
    }
    this.logger.warn(
      `[n8n] configuração incompleta:\n  - ${diag.avisos.join('\n  - ')}`,
    );
  }

  /** Diagnóstico atual (sem chamadas de rede). */
  diagnostics(): N8nConfigDiagnostics {
    const avisos: string[] = [];
    const webhooks: N8nWebhookConfig[] = [];

    for (const { envVar, obrigatorio } of WEBHOOKS) {
      const raw = this.configService.get<string>(envVar)?.trim() ?? '';
      if (!raw) {
        webhooks.push({ envVar, url: null, valida: false });
        if (obrigatorio) avisos.push(`${envVar} não configurado`);
        continue;
      }
      const problema = this.validateUrl(raw);
      webhooks.push({
        envVar,
        url: raw,
        valida: !problema,
        problema: problema ?? undefined,
      });
      if (problema) avisos.push(`${envVar} inválido: ${problema}`);
    }

    const user = this.configService.get<string>('N8N_USER');
    const pass = this.configService.get<string>('N8N_PASSWORD');
    const credenciais = Boolean(user && pass);
    if (!credenciais) {
      avisos.push('N8N_USER/N8N_PASSWORD ausentes (Basic Auth desativado)');
    }

    return { credenciais, webhooks, avisos };
  }

  /** Retorna a descrição do problema, ou null quando a URL é válida. */
  private validateUrl(raw: string): string | null {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return 'não é uma URL absoluta (use https://host/webhook/...)';
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return `protocolo não suportado: ${parsed.protocol}`;
    }
    return null;
  }
}
