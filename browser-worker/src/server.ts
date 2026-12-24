import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import Fastify, { type FastifyInstance, LogController } from 'fastify';
import { checkTarget, METHODS, type Method } from './allowlist.js';
import { BrowserPool } from './browser-pool.js';
import type { Config } from './config.js';
import { WorkerError } from './errors.js';
import { Executor } from './executor.js';

const BODY_LIMIT = 5 * 1024 * 1024;
const MAINTENANCE_MS = 60_000;
const STATS_LOG_EVERY = 5;
const PROBE_URL = 'https://api-seller.uzum.uz/api/seller/shop/';

interface RequestBody {
  accountId: string;
  method: Method;
  url: string;
  headers?: Record<string, string>;
  body?: string | null;
  timeoutMs?: number;
}

const requestSchema = {
  type: 'object',
  required: ['accountId', 'method', 'url'],
  additionalProperties: false,
  properties: {
    accountId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,100}$' },
    method: { type: 'string', enum: METHODS },
    url: { type: 'string', maxLength: 8192 },
    headers: {
      type: 'object',
      maxProperties: 20,
      additionalProperties: { type: 'string', maxLength: 16384 },
    },
    body: { type: ['string', 'null'] },
    timeoutMs: { type: 'integer', minimum: 1000, maximum: 120000 },
  },
} as const;

export interface WorkerServer {
  app: FastifyInstance;
  pool: BrowserPool;
  probe: () => Promise<void>;
}

export function createServer(config: Config, testOptions?: ConstructorParameters<typeof BrowserPool>[2]): WorkerServer {
  const app = Fastify({
    logger: { level: config.logLevel, base: { service: 'uzum-browser-worker' } },
    // Standart log so'rov manzilini yozadi; o'rniga pastda maxfiy ma'lumotsiz bitta qator yoziladi
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: BODY_LIMIT,
    genReqId: (req) => {
      const given = req.headers['x-request-id'];
      return typeof given === 'string' && /^[\w-]{1,100}$/.test(given) ? given : randomUUID();
    },
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false, allowUnionTypes: true } },
  });
  const pool = new BrowserPool(config, app.log, testOptions);
  const executor = new Executor(pool, config);
  const allowRequest = rateLimiter(config.rateLimitPerMinute);
  const secretHash = sha256(config.secret);

  app.setErrorHandler((err: Error & { statusCode?: number }, request, reply) => {
    let error: WorkerError;
    if (err instanceof WorkerError) error = err;
    else if (err.statusCode && err.statusCode < 500) error = new WorkerError('INVALID_REQUEST', err.message);
    else {
      request.log.error({ event: 'internal.error', name: err.name, stack: err.stack });
      error = new WorkerError('INTERNAL', 'Browser worker ichki xatosi', 'unknown');
    }
    const status = err.statusCode === 413 ? 413 : error.httpStatus;
    return reply.code(status).send({
      success: false,
      requestId: request.id,
      error: { code: error.code, message: error.message, outcome: error.outcome },
    });
  });

  // Render shu manzilni tekshiradi: jarayon tirikmi, xolos
  app.get('/health', () => ({ status: 'ok' }));

  app.get('/ready', (_request, reply) => {
    const ready = pool.connected;
    return reply.code(ready ? 200 : 503).send({ ready });
  });

  app.register((internal, _options, done) => {
    internal.addHook('onRequest', (request, _reply, next) => {
      const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? '';
      if (!timingSafeEqual(sha256(token), secretHash)) {
        next(new WorkerError('UNAUTHORIZED', "Worker kaliti noto'g'ri"));
      } else if (!allowRequest()) {
        next(new WorkerError('RATE_LIMITED', "Worker so'rovlar limiti tugadi"));
      } else next();
    });

    internal.get('/internal/status', async () => ({
      ...pool.stats,
      ...executor.stats,
      uptimeSeconds: Math.round(process.uptime()),
      memoryMb: await memoryMb(),
      lastUpstream: executor.lastUpstream,
    }));

    internal.post<{ Body: RequestBody }>('/internal/request', { schema: { body: requestSchema } }, async (request) => {
      const { accountId, method, headers = {}, body = null, timeoutMs = 30_000 } = request.body;
      if (method === 'GET' && body !== null) throw new WorkerError('INVALID_REQUEST', "GET so'rovida body bo'lmaydi");
      const url = checkTarget(method, request.body.url);
      const startedAt = Date.now();
      // Query va body yozilmaydi: ularda qidiruv matni yoki parol bo'lishi mumkin
      const context = { method, host: url.host, path: url.pathname };
      try {
        const result = await executor.execute({ accountId, method, url, headers, body, timeoutMs }, request.log);
        request.log[result.challenge ? 'warn' : 'info']({
          event: 'upstream.response',
          ...context,
          status: result.status,
          challenge: result.challenge,
          durationMs: Date.now() - startedAt,
        });
        const success = result.status >= 200 && result.status < 300;
        return { success, requestId: request.id, ...result };
      } catch (err) {
        if (err instanceof WorkerError) {
          request.log.warn({
            event: 'upstream.failed',
            ...context,
            code: err.code,
            reason: err.message,
            outcome: err.outcome,
            durationMs: Date.now() - startedAt,
          });
        }
        throw err;
      }
    });
    done();
  });

  let ticks = 0;
  const maintenance = setInterval(() => {
    void (async () => {
      await pool.cleanup();
      if (!pool.connected) await pool.start();
      if (++ticks % STATS_LOG_EVERY === 0) {
        app.log.info({ event: 'worker.stats', ...pool.stats, ...executor.stats, memoryMb: await memoryMb() });
      }
    })().catch((err: Error) => app.log.error({ event: 'maintenance.failed', reason: err.message }));
  }, MAINTENANCE_MS);
  maintenance.unref();

  app.addHook('onClose', async () => {
    clearInterval(maintenance);
    await pool.close();
  });

  /**
   * Hisobsiz bitta o'qish so'rovi. 401 JSON - Uzum API'siga yo'l ochiq,
   * challenge=true - Cloudflare bu serverni to'xtatyapti.
   */
  const probe = async () => {
    try {
      const { status, challenge, headers } = await executor.execute(
        { accountId: 'probe', method: 'GET', url: new URL(PROBE_URL), headers: {}, body: null, timeoutMs: 45_000 },
        app.log,
      );
      app.log.info({
        event: 'probe.result',
        reachable: !challenge,
        challenge,
        status,
        contentType: headers['content-type'],
        memoryMb: await memoryMb(),
      });
    } catch (err) {
      app.log.warn({ event: 'probe.result', reachable: false, reason: (err as Error).message });
    }
  };

  return { app, pool, probe };
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function rateLimiter(perMinute: number): () => boolean {
  let windowStart = 0;
  let count = 0;
  return () => {
    const now = Date.now();
    if (now - windowStart >= 60_000) {
      windowStart = now;
      count = 0;
    }
    return ++count <= perMinute;
  };
}

/** Konteynerning umumiy xotirasi (Chromium bilan birga); cgroup bo'lmasa faqat Node jarayoni. */
async function memoryMb(): Promise<number> {
  const raw = await readFile('/sys/fs/cgroup/memory.current', 'utf8').catch(() => '');
  return Math.round((Number(raw) || process.memoryUsage().rss) / 1024 / 1024);
}
