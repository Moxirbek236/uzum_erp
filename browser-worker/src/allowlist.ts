import { WorkerError } from './errors.js';

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type Method = (typeof METHODS)[number];

interface Rule {
  host: string;
  prefix: string;
  methods: readonly Method[];
}

const READ: readonly Method[] = ['GET'];

/** Birinchi mos kelgan qoida ishlaydi, shuning uchun torroq qoidalar yuqorida turadi. */
const RULES: Rule[] = [
  // Moliya bo'limi faqat o'qiladi: pul yechish kabi amallar worker orqali o'tmaydi
  { host: 'api.uzum.uz', prefix: '/api/seller/finance/', methods: READ },
  { host: 'api.uzum.uz', prefix: '/api/v1/seller/finance/', methods: READ },
  { host: 'api-seller.uzum.uz', prefix: '/api/seller/finance/', methods: READ },
  { host: 'api-seller.uzum.uz', prefix: '/api/v1/seller/finance/', methods: READ },

  { host: 'api.uzum.uz', prefix: '/api/auth/seller/check_token', methods: ['POST'] },
  { host: 'api.uzum.uz', prefix: '/api/seller/', methods: METHODS },
  { host: 'api.uzum.uz', prefix: '/api/product/', methods: ['PUT'] },
  { host: 'api.uzum.uz', prefix: '/api/assortment/v1/', methods: METHODS },
  { host: 'api-seller.uzum.uz', prefix: '/api/oauth/token', methods: ['POST'] },
  { host: 'api-seller.uzum.uz', prefix: '/api/seller/', methods: METHODS },
  { host: 'api-seller.uzum.uz', prefix: '/api/v1/seller/', methods: READ },
  { host: 'analytics-seller.uzum.uz', prefix: '/cubejs-api/v1/', methods: ['GET', 'POST'] },
];

export const LOGIN_PATH = '/api/oauth/token';

/** Manzilni tekshiradi. Rasmiy OpenAPI (/api/seller-openapi) ataylab ro'yxatda yo'q. */
export function checkTarget(method: Method, raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WorkerError('INVALID_REQUEST', "url noto'g'ri");
  }
  // URL ../ va shunga o'xshashlarni jimgina yig'ib yuboradi, shuning uchun xom yo'l tekshiriladi
  const path = /^https:\/\/[^/?#\\]+([^?#]*)/i.exec(raw)?.[1];
  const suspicious =
    path === undefined ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    // Kodlangan "/", "\", "." va ".." qoidalarni chetlab o'tishga xizmat qilishi mumkin
    /%2f|%5c|%2e|\\|\/\.{1,2}(\/|$)|\/\//i.test(path);
  const rule = RULES.find(
    (r) =>
      r.host === url.hostname &&
      (r.prefix.endsWith('/') ? url.pathname.startsWith(r.prefix) : url.pathname === r.prefix),
  );
  if (suspicious || !rule?.methods.includes(method)) {
    throw new WorkerError('TARGET_NOT_ALLOWED', "Bu manzil yoki metodga ruxsat yo'q");
  }
  url.hash = '';
  return url;
}

/** Sahifaning o'zi yuklaydigan resurslar uchun: brauzer uzum.uz'dan tashqariga chiqmaydi. */
export function isUzumHost(raw: string): boolean {
  const { protocol, hostname } = new URL(raw);
  return protocol === 'https:' && (hostname === 'uzum.uz' || hostname.endsWith('.uzum.uz'));
}
