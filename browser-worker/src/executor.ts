import type { FastifyBaseLogger } from 'fastify';
import type { Page } from 'playwright';
import { LOGIN_PATH, type Method } from './allowlist.js';
import type { BrowserPool, Tab } from './browser-pool.js';
import type { Config } from './config.js';
import { ChallengeError, WorkerError } from './errors.js';
import { isChallenge, returnedHeaders, splitHeaders } from './headers.js';
import { Semaphore } from './semaphore.js';

const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

export interface UpstreamRequest {
  accountId: string;
  method: Method;
  url: URL;
  headers: Record<string, string>;
  body: string | null;
  timeoutMs: number;
}

export interface UpstreamResponse {
  status: number;
  headers: Record<string, string>;
  bodyEncoding: 'utf8' | 'base64';
  body: string;
  challenge: boolean;
  sessionExpired: boolean;
}

type PageResult =
  | { kind: 'response'; status: number; base64: string }
  | { kind: 'redirect' }
  | { kind: 'too_large' }
  | { kind: 'timeout' }
  | { kind: 'failed'; message: string };

/** So'rovni hisobning Chromium sahifasi ichida fetch() bilan bajaradi. */
export class Executor {
  private readonly slots: Semaphore;
  lastUpstream: { at: string; status: number; challenge: boolean } | null = null;

  constructor(
    private readonly pool: BrowserPool,
    private readonly config: Config,
  ) {
    this.slots = new Semaphore(config.maxConcurrency, config.maxQueue);
  }

  get stats() {
    return this.slots.stats;
  }

  async execute(request: UpstreamRequest, log: FastifyBaseLogger): Promise<UpstreamResponse> {
    const deadline = Date.now() + request.timeoutMs;
    const release = await this.slots.acquire(request.timeoutMs);
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          return await this.attempt(request, deadline);
        } catch (err) {
          if (err instanceof ChallengeError) return this.record(challengeResponse(err.status));
          if (!(err instanceof WorkerError)) throw err;
          const retryable =
            ['BROWSER_UNAVAILABLE', 'ORIGIN_UNAVAILABLE', 'UPSTREAM_NETWORK'].includes(err.code) &&
            // Yozuvchi amal faqat Uzumga ketmagani aniq bo'lsa takrorlanadi
            (request.method === 'GET' || err.outcome === 'not_sent');
          if (!retryable || attempt >= this.config.maxRetries || deadline - Date.now() < 1000) throw err;
          log.warn({ event: 'upstream.retry', code: err.code, attempt: attempt + 1 });
        }
      }
    } finally {
      release();
    }
  }

  private record(response: UpstreamResponse): UpstreamResponse {
    this.lastUpstream = {
      at: new Date().toISOString(),
      status: response.status,
      challenge: response.challenge,
    };
    return response;
  }

  private async attempt(request: UpstreamRequest, deadline: number): Promise<UpstreamResponse> {
    const { headers, cookie } = splitHeaders(request.headers);
    const lease = await this.pool.acquire(
      { accountId: request.accountId, authorization: headers.authorization, cookie },
      remaining(deadline),
    );
    let healthy = false;
    const watcher = watchResponse(lease.tab, request);
    try {
      const result = await this.fetchInPage(
        lease.tab.page,
        request,
        headers,
        cookie !== undefined,
        remaining(deadline),
      );
      const response = toResponse(result, await watcher.response(), request);
      healthy = true;
      // Login sahifasi bir martalik: undagi holat keyingi loginga o'tmaydi
      if (response.sessionExpired || request.url.pathname === LOGIN_PATH) lease.expire();
      return this.record(response);
    } finally {
      watcher.stop();
      await lease.release(healthy);
    }
  }

  private async fetchInPage(
    page: Page,
    request: UpstreamRequest,
    headers: Record<string, string>,
    withCookies: boolean,
    timeoutMs: number,
  ): Promise<PageResult> {
    let timer: NodeJS.Timeout | undefined;
    // Sahifa osilib qolsa ichkaridagi AbortController ishlamaydi, shuning uchun tashqi chegara ham bor
    const hardStop = new Promise<PageResult>((resolve) => {
      timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs + 1000);
    });
    const run = page.evaluate(
      async (input): Promise<PageResult> => {
        const abort = new AbortController();
        const timeout = setTimeout(() => abort.abort(), input.timeoutMs);
        try {
          const res = await fetch(input.url, {
            method: input.method,
            headers: input.headers,
            body: input.body,
            credentials: input.withCookies ? 'include' : 'same-origin',
            redirect: 'manual',
            signal: abort.signal,
          });
          if (res.type === 'opaqueredirect') return { kind: 'redirect' };
          if (Number(res.headers.get('content-length')) > input.maxBytes) return { kind: 'too_large' };
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (bytes.length > input.maxBytes) return { kind: 'too_large' };
          let binary = '';
          for (let i = 0; i < bytes.length; i += 32768) {
            binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
          }
          return { kind: 'response', status: res.status, base64: btoa(binary) };
        } catch (err) {
          if (abort.signal.aborted) return { kind: 'timeout' };
          return { kind: 'failed', message: String(err) };
        } finally {
          clearTimeout(timeout);
        }
      },
      {
        url: request.url.href,
        method: request.method,
        headers,
        body: request.body,
        withCookies,
        timeoutMs,
        maxBytes: MAX_RESPONSE_BYTES,
      },
    );
    try {
      return await Promise.race([run, hardStop]);
    } catch {
      throw new WorkerError('UPSTREAM_NETWORK', "So'rov paytida brauzer sahifasi yopilib qoldi", 'unknown');
    } finally {
      clearTimeout(timer);
      run.catch(() => undefined);
    }
  }
}

/** So'rovning o'zi yuborilmadi, lekin ERP uchun ma'nosi bir xil: Cloudflare bu serverni to'xtatyapti. */
function challengeResponse(status: number): UpstreamResponse {
  return {
    status,
    headers: { 'cf-mitigated': 'challenge' },
    bodyEncoding: 'utf8',
    body: '',
    challenge: true,
    sessionExpired: false,
  };
}

interface Seen {
  status: number;
  headers: Record<string, string>;
}

function toResponse(result: PageResult, seen: Seen | undefined, request: UpstreamRequest): UpstreamResponse {
  if (result.kind === 'timeout') {
    throw new WorkerError('UPSTREAM_TIMEOUT', `Uzum ${request.timeoutMs} ms ichida javob bermadi`, 'unknown');
  }
  if (result.kind === 'too_large') {
    throw new WorkerError('RESPONSE_TOO_LARGE', 'Uzum javobi juda katta', 'unknown');
  }
  let status: number;
  let bytes = Buffer.alloc(0);
  if (result.kind === 'response') {
    status = result.status;
    bytes = Buffer.from(result.base64, 'base64');
  } else if (seen) {
    // Redirect va CORS headerisiz javoblarning (masalan Cloudflare sahifasi) matni olinmaydi, holati yetarli
    status = seen.status;
  } else {
    const reason = result.kind === 'failed' ? result.message.slice(0, 200) : 'redirect';
    throw new WorkerError('UPSTREAM_NETWORK', `Uzum bilan aloqa bo'lmadi: ${reason}`, 'unknown');
  }

  const all = seen?.headers ?? {};
  const encoding = /json|text|xml|javascript|urlencoded/i.test(all['content-type'] ?? 'text') ? 'utf8' : 'base64';
  const body = bytes.toString(encoding);
  return {
    status,
    headers: returnedHeaders(all, request.url.pathname === LOGIN_PATH),
    bodyEncoding: encoding,
    body,
    challenge: isChallenge(status, all, encoding === 'utf8' ? body : ''),
    sessionExpired: status === 401,
  };
}

const HEADERS_WAIT_MS = 300;

/** Shu so'rovning tarmoqdagi holati va headerlarini kuzatadi (tab bir vaqtda bitta so'rov bajaradi). */
function watchResponse({ network }: Tab, target: UpstreamRequest) {
  const responses = new Map<string, Seen>();
  let requestId: string | undefined;
  let notify: (() => void) | undefined;

  const onRequest = (event: { requestId: string; type?: string; request: { url: string; method: string } }) => {
    if (event.type === 'Fetch' && event.request.method === target.method && event.request.url === target.url.href) {
      requestId ??= event.requestId;
      notify?.();
    }
  };
  const onResponse = (event: { requestId: string; statusCode: number; headers: Record<string, string> }) => {
    if (responses.has(event.requestId)) return;
    const headers = Object.fromEntries(Object.entries(event.headers).map(([k, v]) => [k.toLowerCase(), v]));
    responses.set(event.requestId, { status: event.statusCode, headers });
    notify?.();
  };
  network.on('Network.requestWillBeSent', onRequest);
  network.on('Network.responseReceivedExtraInfo', onResponse);

  const current = () => (requestId === undefined ? undefined : responses.get(requestId));
  return {
    /** Tarmoq hodisasi sahifa javobidan sal kechroq kelishi mumkin. */
    async response(): Promise<Seen | undefined> {
      if (!current()) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, HEADERS_WAIT_MS);
          notify = () => {
            if (!current()) return;
            clearTimeout(timer);
            resolve();
          };
        });
      }
      return current();
    },
    stop() {
      network.off('Network.requestWillBeSent', onRequest);
      network.off('Network.responseReceivedExtraInfo', onResponse);
    },
  };
}

function remaining(deadline: number): number {
  return Math.max(1, deadline - Date.now());
}
