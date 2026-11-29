import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AssistantWebhookLog } from './entities/assistant-webhook-log.entity';
import { N8nWebhookClient, N8N_TIMEOUTS_MS } from './n8n-webhook.client';

function makeResponse(
  body: unknown,
  status = 200,
  contentType = 'application/json',
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': contentType },
  });
}

describe('N8nWebhookClient', () => {
  let client: N8nWebhookClient;

  const logRepo = {
    create: jest.fn((x) => x),
    save: jest.fn(async (x) => ({ id: 1, ...x })),
  };

  const configService = {
    get: jest.fn(),
  };

  let fetchSpy: jest.SpyInstance;

  beforeEach(async () => {
    jest.clearAllMocks();
    configService.get.mockImplementation((key: string) => {
      const map: Record<string, string | null> = {
        N8N_USER: 'n8n-user',
        N8N_PASSWORD: 'n8n-pass',
      };
      return map[key] ?? null;
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        N8nWebhookClient,
        { provide: ConfigService, useValue: configService },
        {
          provide: getRepositoryToken(AssistantWebhookLog),
          useValue: logRepo,
        },
      ],
    }).compile();

    client = module.get(N8nWebhookClient);
    fetchSpy = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('#21 sends Basic Auth and returns parsed JSON on 2xx', async () => {
    fetchSpy.mockResolvedValue(makeResponse({ output: 'ok' }));

    const result = await client.call({
      webhook: 'chat',
      url: 'https://n8n.example.com/webhook/chat',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatInput: 'oi' }),
    });

    expect(result.ok).toBe(true);
    expect(result.json).toEqual({ output: 'ok' });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://n8n.example.com/webhook/chat',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization:
            'Basic ' + Buffer.from('n8n-user:n8n-pass').toString('base64'),
        }),
        signal: expect.any(AbortSignal),
      }),
    );
    expect(logRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ webhook: 'chat', ok: true, http_code: 200 }),
    );
  });

  it('#22 records HTTP failures without throwing', async () => {
    fetchSpy.mockResolvedValue(makeResponse({ error: 'boom' }, 500));

    const result = await client.call({
      webhook: 'kb-ingest',
      url: 'https://n8n.example.com/webhook/kb-ingest',
      body: 'x',
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe(500);
    expect(result.erro).toBe('HTTP 500');
    expect(logRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        webhook: 'kb-ingest',
        ok: false,
        http_code: 500,
        erro: 'HTTP 500',
      }),
    );
  });

  it('#23 translates a timeout into a readable error', async () => {
    const timeoutErr = new Error('The operation was aborted due to timeout');
    timeoutErr.name = 'TimeoutError';
    fetchSpy.mockRejectedValue(timeoutErr);

    const result = await client.call({
      webhook: 'chat',
      url: 'https://n8n.example.com/webhook/chat',
      body: 'x',
    });

    expect(result.ok).toBe(false);
    expect(result.erro).toBe(`timeout após ${N8N_TIMEOUTS_MS.chat}ms`);
    expect(logRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, http_code: null }),
    );
  });

  it('#24 fails fast without credentials and still logs', async () => {
    configService.get.mockReturnValue(null);

    const result = await client.call({
      webhook: 'chat',
      url: 'https://n8n.example.com/webhook/chat',
      body: 'x',
    });

    expect(result.ok).toBe(false);
    expect(result.erro).toContain('credenciais Basic Auth ausentes');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(logRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        erro: expect.stringContaining('credenciais'),
      }),
    );
  });

  it('#25 logging failure never breaks the call', async () => {
    fetchSpy.mockResolvedValue(makeResponse({ output: 'ok' }));
    logRepo.save.mockRejectedValueOnce(new Error('db down'));

    const result = await client.call({
      webhook: 'chat',
      url: 'https://n8n.example.com/webhook/chat',
      body: 'x',
    });

    expect(result.ok).toBe(true);
  });

  it('#26 skips logging when log: false', async () => {
    fetchSpy.mockResolvedValue(makeResponse({ output: 'ok' }));

    await client.call({
      webhook: 'chat',
      url: 'https://n8n.example.com/webhook/chat',
      body: 'x',
      log: false,
    });

    expect(logRepo.save).not.toHaveBeenCalled();
  });
});
