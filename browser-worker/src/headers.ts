import { WorkerError } from './errors.js';

/** Chaqiruvchi yuborishi mumkin bo'lgan headerlar. */
const FORWARDED = new Set(['accept', 'accept-language', 'authorization', 'content-type', 'x-iid']);
/** Bularni Chromium o'zi qo'yadi, kelgan qiymat e'tiborga olinmaydi. */
const BROWSER_OWNED = new Set(['user-agent', 'origin', 'referer']);
const RETURNED = ['content-type', 'content-disposition', 'retry-after', 'server', 'cf-ray', 'cf-mitigated'];

export interface SplitHeaders {
  headers: Record<string, string>;
  cookie?: string;
}

export function splitHeaders(input: Record<string, string>): SplitHeaders {
  const headers: Record<string, string> = {};
  let cookie: string | undefined;
  for (const [rawName, value] of Object.entries(input)) {
    const name = rawName.toLowerCase();
    if (/[\r\n\0]/.test(value)) throw new WorkerError('INVALID_REQUEST', `${name} headeri noto'g'ri`);
    if (name === 'cookie') cookie = value;
    else if (FORWARDED.has(name)) headers[name] = value;
    else if (!BROWSER_OWNED.has(name)) {
      throw new WorkerError('INVALID_REQUEST', `Ruxsat etilmagan header: ${name.slice(0, 50)}`);
    }
  }
  return { headers, cookie };
}

const COOKIE_ATTRIBUTES = new Set(['path', 'domain', 'expires', 'max-age', 'samesite', 'priority']);

/** ERP token sifatida Set-Cookie qatorini saqlashi mumkin: undan faqat nom=qiymat juftlarini oladi. */
export function parseCookies(raw: string): { name: string; value: string }[] {
  const cookies = new Map<string, string>();
  // Bir nechta Set-Cookie "a=1; Path=/, b=2; Path=/" ko'rinishida qo'shilib keladi
  for (const part of raw.split(/;|,(?=\s*[^;,=\s]+=)/)) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const name = part.slice(0, eq).trim();
    if (!COOKIE_ATTRIBUTES.has(name.toLowerCase())) cookies.set(name, part.slice(eq + 1).trim());
  }
  return [...cookies].map(([name, value]) => ({ name, value }));
}

export function returnedHeaders(all: Record<string, string>, withSetCookie: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of RETURNED) if (all[name]) headers[name] = all[name];
  if (withSetCookie && all['set-cookie']) headers['set-cookie'] = all['set-cookie'].replaceAll('\n', ', ');
  return headers;
}

export function isChallenge(status: number, headers: Record<string, string>, body: string): boolean {
  if (headers['cf-mitigated'] === 'challenge') return true;
  return (
    [403, 429, 503].includes(status) &&
    (headers['content-type'] ?? '').includes('text/html') &&
    /just a moment|challenge-platform|cf-chl/i.test(body)
  );
}
