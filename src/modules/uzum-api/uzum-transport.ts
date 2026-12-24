import { createHash, randomUUID } from 'node:crypto';

/** Worker javobni tayyorlab ulgurishi uchun uning o'z chegarasidan biroz ko'proq kutamiz. */
const WORKER_GRACE_MS = 5_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const OPEN_API_PATH = '/api/seller-openapi';
/** Bularni worker'dagi Chromium o'zi qo'yadi. */
const BROWSER_HEADERS = ['user-agent', 'origin', 'referer'];
const EMPTY_BODY_STATUSES = [204, 205, 304];

interface WorkerReply {
  success: boolean;
  status?: number;
  headers?: Record<string, string>;
  bodyEncoding?: 'utf8' | 'base64';
  body?: string;
  error?: { code: string; message: string; outcome: 'not_sent' | 'unknown' };
}

/** So'rov Uzumgacha yetmadi yoki natijasi noma'lum. Uzumning o'z xatolari oddiy Response bo'lib qaytadi. */
export class UzumTransportError extends Error {
  constructor(
    message: string,
    readonly code: string,
    /** false bo'lsa so'rov Uzumga ketmagani aniq. */
    readonly maybeSent: boolean,
  ) {
    super(message);
    this.name = 'UzumTransportError';
  }
}

export interface UzumRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

/**
 * Seller kabinetiga boradigan barcha so'rovlar shu yerdan o'tadi. Oddiy fetch() kabi Response qaytaradi,
 * shuning uchun chaqiruvchi so'rov to'g'ridan-to'g'ri yoki Chromium orqali ketganini bilmaydi.
 * UZUM_TRANSPORT=browser - Browser Worker, boshqa holatda to'g'ridan-to'g'ri HTTP.
 * Rasmiy OpenAPI hech qachon Chromium orqali ketmaydi.
 */
export function uzumFetch(
  input: string | URL,
  init: UzumRequestInit = {},
): Promise<Response> {
  const url = new URL(input);
  const viaBrowser =
    process.env.UZUM_TRANSPORT === 'browser' &&
    !url.pathname.startsWith(OPEN_API_PATH);
  return viaBrowser ? browserFetch(url, init) : fetch(input, init);
}

async function browserFetch(
  url: URL,
  init: UzumRequestInit,
): Promise<Response> {
  const { UZUM_BROWSER_WORKER_URL: base, UZUM_BROWSER_WORKER_SECRET: secret } =
    process.env;
  if (!base || !secret) {
    throw new UzumTransportError(
      'Browser Worker sozlanmagan: UZUM_BROWSER_WORKER_URL va UZUM_BROWSER_WORKER_SECRET kerak.',
      'WORKER_NOT_CONFIGURED',
      false,
    );
  }

  const method = init.method ?? 'GET';
  const headers = Object.fromEntries(
    Object.entries(init.headers ?? {}).filter(
      ([name]) => !BROWSER_HEADERS.includes(name.toLowerCase()),
    ),
  );
  const timeoutMs = workerTimeout();
  const limit = AbortSignal.timeout(timeoutMs + WORKER_GRACE_MS);

  let reply: WorkerReply;
  try {
    const res = await fetch(new URL('/internal/request', base), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/json',
        'X-Request-Id': randomUUID(),
      },
      body: JSON.stringify({
        accountId: accountId(headers),
        method,
        url: url.href,
        headers,
        body: init.body ?? null,
        timeoutMs,
      }),
      signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit,
    });
    reply = (await res.json()) as WorkerReply;
  } catch (err) {
    // ECONNREFUSED/ENOTFOUND: ulanish ochilmagan, demak hech narsa yuborilmagan
    const cause = (err as { cause?: { code?: string } }).cause?.code ?? '';
    const maybeSent = !['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(
      cause,
    );
    throw unavailable(
      method,
      'WORKER_UNAVAILABLE',
      'Browser Worker javob bermayapti',
      maybeSent,
    );
  }

  if (reply.error || reply.status === undefined) {
    const {
      code = 'WORKER_ERROR',
      message = "noto'g'ri javob",
      outcome,
    } = reply.error ?? {};
    throw unavailable(
      method,
      code,
      `Browser Worker: ${message}`,
      outcome !== 'not_sent',
    );
  }
  const body = Buffer.from(reply.body ?? '', reply.bodyEncoding ?? 'utf8');
  return new Response(
    EMPTY_BODY_STATUSES.includes(reply.status) ? null : body,
    {
      status: reply.status,
      headers: reply.headers,
    },
  );
}

function unavailable(
  method: string,
  code: string,
  message: string,
  maybeSent: boolean,
) {
  const warning =
    maybeSent && method !== 'GET'
      ? " Amal bajarilgan bo'lishi mumkin: qayta yuborishdan oldin kabinetdan tekshiring."
      : '';
  return new UzumTransportError(`${message}.${warning}`, code, maybeSent);
}

function workerTimeout(): number {
  const value = Number(process.env.UZUM_BROWSER_TIMEOUT);
  if (!Number.isInteger(value) || value < 1000) return DEFAULT_TIMEOUT_MS;
  return Math.min(value, MAX_TIMEOUT_MS);
}

/** ERP hisobni Uzum tokeni bilan ajratadi, worker sessiyasi ham shunga bog'lanadi. Tokenning o'zi emas, hash'i ketadi. */
function accountId(headers: Record<string, string>): string {
  const credential = headers.Cookie ?? headers.Authorization;
  if (!credential) return 'anonymous';
  return createHash('sha256').update(credential).digest('hex').slice(0, 32);
}
