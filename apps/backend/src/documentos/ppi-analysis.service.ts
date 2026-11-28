import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';

/**
 * Resultado estruturado devolvido pelo webhook n8n de análise PPI
 * (heteroidentificação étnico-racial por visão computacional).
 *
 * O resultado é apenas uma pré-avaliação consultiva: nunca decide o status
 * do documento — a homologação continua sendo humana (Banca).
 */
export interface PpiAnalysisResult {
  is_PPI: boolean;
  nivel_confianca: string;
  justificativa: string;
  informativo_responsabilidade: string;
}

/** Entrada para a análise: foto já capturada e codificada em base64. */
export interface PpiAnalysisInput {
  candidaturaId: number;
  documentType: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  dataBase64: string;
  capture?: {
    capturedAt?: string;
    source?: string;
    facingMode?: string;
    jpegEncodeQuality?: number;
    dimensions?: { widthPx?: number; heightPx?: number };
  };
}

/** Timeout (ms) para a chamada ao n8n — modelo de visão pode ser lento. */
const N8N_PPI_TIMEOUT_MS = 60_000;

/**
 * Cliente server-to-server para o webhook n8n de análise PPI.
 *
 * Fail-open: qualquer falha (sem configuração, timeout, HTTP não-ok, JSON
 * inválido) retorna `null` e nunca bloqueia o upload da foto.
 */
@Injectable()
export class PpiAnalysisService {
  private readonly logger = new Logger(PpiAnalysisService.name);

  constructor(private readonly configService: ConfigService) {}

  /** True quando o webhook está configurado no `.env`. */
  isConfigured(): boolean {
    return Boolean(this.configService.get<string>('N8N_PPI_ANALYSIS_URL')?.trim());
  }

  /**
   * Envia a foto ao n8n e devolve o resultado estruturado, ou `null` em falha.
   */
  async analyzePpiPhoto(input: PpiAnalysisInput): Promise<PpiAnalysisResult | null> {
    const url = this.configService.get<string>('N8N_PPI_ANALYSIS_URL')?.trim();
    if (!url) {
      return null;
    }

    const n8nUser = this.configService.get<string>('N8N_USER');
    const n8nPass = this.configService.get<string>('N8N_PASSWORD');

    const payload = {
      schemaVersion: '1.0',
      requestId: randomUUID(),
      sentAt: new Date().toISOString(),
      source: {
        application: 'candidate-app',
        version: '0.1.0',
        platform: 'web',
      },
      submission: {
        candidaturaId: input.candidaturaId,
        documentType: input.documentType,
      },
      capture: {
        capturedAt: input.capture?.capturedAt ?? new Date().toISOString(),
        source: input.capture?.source ?? 'camera',
        facingMode: input.capture?.facingMode ?? 'user',
        jpegEncodeQuality: input.capture?.jpegEncodeQuality ?? 0.92,
        dimensions: {
          widthPx: input.capture?.dimensions?.widthPx ?? 0,
          heightPx: input.capture?.dimensions?.heightPx ?? 0,
        },
      },
      photo: {
        fileName: input.fileName,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        dataBase64: input.dataBase64,
      },
    };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (n8nUser && n8nPass) {
      headers.Authorization =
        'Basic ' + Buffer.from(`${n8nUser}:${n8nPass}`).toString('base64');
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), N8N_PPI_TIMEOUT_MS);
      try {
        const res = await globalThis.fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        if (!res.ok) {
          this.logger.warn(
            `n8n PPI analysis HTTP ${res.status} para candidatura ${input.candidaturaId}`,
          );
          return null;
        }
        const body = (await res.json()) as Partial<PpiAnalysisResult>;
        if (typeof body.is_PPI !== 'boolean') {
          this.logger.warn(
            `n8n PPI analysis resposta sem is_PPI para candidatura ${input.candidaturaId}`,
          );
          return null;
        }
        this.logger.log(
          `n8n PPI analysis OK para candidatura ${input.candidaturaId}: is_PPI=${body.is_PPI}`,
        );
        return {
          is_PPI: body.is_PPI,
          nivel_confianca: body.nivel_confianca ?? '',
          justificativa: body.justificativa ?? '',
          informativo_responsabilidade: body.informativo_responsabilidade ?? '',
        };
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      this.logger.warn(
        `n8n PPI analysis falhou para candidatura ${input.candidaturaId}: ${String(err)}`,
      );
      return null;
    }
  }
}