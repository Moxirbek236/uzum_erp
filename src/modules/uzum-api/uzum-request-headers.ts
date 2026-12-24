import { randomUUID } from 'node:crypto';

const UZUM_ORIGIN = 'https://seller.uzum.uz';
const UZUM_USER_AGENT =
  process.env.UZUM_USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

// x-iid browser install/device identifikatori: env orqali barqaror qiymat berish mumkin.
const UZUM_IID = process.env.UZUM_X_IID || randomUUID();

export interface UzumHeadersOptions {
  token?: string;
  accept?: string;
  contentType?: string;
}

/** Seller kabineti so'rovlarida brauzer yuboradigan umumiy headerlar. */
export function createUzumHeaders(options: UzumHeadersOptions = {}): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: options.accept || 'application/json, text/plain, */*',
    'Accept-Language': 'uz-UZ,uz;q=0.9,en-US;q=0.8,en;q=0.7',
    Origin: UZUM_ORIGIN,
    Referer: `${UZUM_ORIGIN}/`,
    'User-Agent': UZUM_USER_AGENT,
    'x-iid': UZUM_IID,
  };

  if (options.token) {
    if (options.token.includes('=')) headers.Cookie = options.token;
    else headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.contentType) headers['Content-Type'] = options.contentType;
  return headers;
}
