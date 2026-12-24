import type { Browser } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type Config } from '../src/config.js';
import { createServer, type WorkerServer } from '../src/server.js';
import { FakeUzum } from './fake-uzum.js';

const SECRET = 'test-secret-test-secret-test-secret';
const API = 'https://api.uzum.uz/api/seller';

const uzum = new FakeUzum();
let worker: WorkerServer;

const config = (over: Partial<Config> = {}): Config => ({
  ...loadConfig({
    WORKER_SECRET: SECRET,
    LOG_LEVEL: 'silent',
    CHROMIUM_EXECUTABLE_PATH: process.env.CHROMIUM_EXECUTABLE_PATH,
  }),
  ...over,
});

interface Reply {
  success: boolean;
  status: number;
  body: string;
  bodyEncoding: string;
  headers: Record<string, string>;
  challenge: boolean;
  sessionExpired: boolean;
  requestId: string;
  error: { code: string; outcome: string; message: string };
}

async function send(payload: object, target = worker, auth = `Bearer ${SECRET}`) {
  const res = await target.app.inject({
    method: 'POST',
    url: '/internal/request',
    headers: { authorization: auth, 'x-request-id': 'req-1' },
    payload: { accountId: 'a', method: 'GET', ...payload },
  });
  return { http: res.statusCode, ...res.json<Reply>() };
}
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const last = () => uzum.seen[uzum.seen.length - 1];

beforeAll(async () => {
  await uzum.start();
  worker = createServer(config(), uzum.chromiumOptions);
  await worker.pool.start();
});
afterAll(async () => {
  await worker.app.close();
  uzum.stop();
});
beforeEach(() => {
  uzum.seen.length = 0;
});

describe('kirish nazorati', () => {
  it('health ochiq va maxfiy narsa bermaydi, ready Chromium holatini aytadi', async () => {
    expect((await worker.app.inject('/health')).json()).toEqual({ status: 'ok' });
    expect((await worker.app.inject('/ready')).json()).toEqual({ ready: true });
  });

  it("kalitsiz yoki noto'g'ri kalit bilan rad etadi", async () => {
    expect((await send({ url: `${API}/shop/` }, worker, '')).http).toBe(401);
    expect((await send({ url: `${API}/shop/` }, worker, 'Bearer xato')).error.code).toBe('UNAUTHORIZED');
    expect((await worker.app.inject('/internal/status')).statusCode).toBe(401);
    expect(uzum.seen).toHaveLength(0);
  });

  it('qisqa kalit bilan ishga tushmaydi', () => {
    expect(() => loadConfig({ WORKER_SECRET: 'qisqa' })).toThrow('WORKER_SECRET');
  });

  it.each([
    ['boshqa host', 'GET', 'https://example.com/api/seller/'],
    ["o'xshash host", 'GET', 'https://api.uzum.uz.example.com/api/seller/'],
    ['http', 'GET', 'http://api.uzum.uz/api/seller/'],
    ['boshqa port', 'GET', 'https://api.uzum.uz:8443/api/seller/'],
    ['userinfo', 'GET', 'https://a:b@api.uzum.uz/api/seller/'],
    ['..', 'GET', 'https://api.uzum.uz/api/seller/../admin'],
    [".. orqali ruxsatli yo'lga", 'GET', 'https://api.uzum.uz/x/../api/seller/shop/'],
    ['kodlangan ..', 'GET', 'https://api.uzum.uz/api/seller/%2e%2e/admin'],
    ['kodlangan /', 'GET', 'https://api.uzum.uz/api/seller/a%2Fb'],
    ['OpenAPI', 'GET', 'https://api-seller.uzum.uz/api/seller-openapi/v1/shops'],
    ['moliyaga yozish', 'POST', 'https://api.uzum.uz/api/seller/finance/withdraw'],
    ["ro'yxatda yo'q yo'l", 'GET', 'https://api.uzum.uz/api/admin'],
  ])('ruxsatsiz manzilni rad etadi: %s', async (_name, method, url) => {
    const res = await send({ method, url });
    expect(res.http).toBe(403);
    expect(res.error).toMatchObject({ code: 'TARGET_NOT_ALLOWED', outcome: 'not_sent' });
    expect(uzum.seen).toHaveLength(0);
  });

  it("noto'g'ri so'rovlarni rad etadi", async () => {
    const url = `${API}/shop/`;
    for (const bad of [
      { url, method: 'TRACE' },
      { url, accountId: '../x' },
      { url, ortiqcha: 1 },
      { url, headers: { Host: 'evil' } },
      { url, body: 'x' },
      { url, timeoutMs: 5 },
    ]) {
      expect((await send(bad)).error.code).toBe('INVALID_REQUEST');
    }
    expect((await send({ url, method: 'POST', body: 'x'.repeat(6 * 1024 * 1024) })).http).toBe(413);
  });

  it("so'rovlar limitidan oshganda 429 beradi", async () => {
    const limited = createServer(config({ rateLimitPerMinute: 1 }), uzum.chromiumOptions);
    const url = 'https://example.com/';
    expect((await send({ url }, limited)).http).toBe(403);
    expect((await send({ url }, limited)).http).toBe(429);
    await limited.app.close();
  });
});

describe("Uzumga so'rov", () => {
  it('JSON javobni aynan, brauzer headerlari bilan qaytaradi', async () => {
    const res = await send({
      method: 'POST',
      url: `${API}/shop/1/invoice?page=0`,
      headers: {
        ...bearer('t1'),
        'Content-Type': 'application/json',
        'x-iid': 'iid',
        'User-Agent': 'soxta',
        Origin: 'https://x',
      },
      body: '{"a":1}',
    });
    expect(res).toMatchObject({ http: 200, success: true, status: 200, bodyEncoding: 'utf8', requestId: 'req-1' });
    expect(JSON.parse(res.body)).toEqual({ id: '12345678901234567890', echo: '{"a":1}' });
    const { headers, path } = last();
    expect(path).toBe('/api/seller/shop/1/invoice?page=0');
    expect(headers).toMatchObject({
      authorization: 'Bearer t1',
      'x-iid': 'iid',
      origin: 'https://seller.uzum.uz',
      referer: 'https://seller.uzum.uz/',
    });
    expect(headers['user-agent']).toContain('Chrome');
    expect(headers['user-agent']).not.toContain('soxta');
  });

  it('PUT, PATCH va DELETE ishlaydi', async () => {
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      expect((await send({ method, url: `${API}/x`, headers: bearer('t1'), body: '{}' })).success).toBe(true);
      expect(last().method).toBe(method);
    }
  });

  it('PDF va oddiy matnni buzmasdan qaytaradi', async () => {
    const pdf = await send({ url: `${API}/pdf` });
    expect(pdf.bodyEncoding).toBe('base64');
    expect([...Buffer.from(pdf.body, 'base64')]).toEqual([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x80]);
    expect((await send({ url: `${API}/text` })).body).toBe("oddiy matn: o'zbekcha ў");
  });

  it('Cloudflare tekshiruvini 403 va challenge=true deb qaytaradi, qayta urinmaydi', async () => {
    const res = await send({ url: `${API}/challenge`, headers: bearer('t1') });
    expect(res).toMatchObject({ http: 200, success: false, status: 403, challenge: true });
    expect(res.headers['cf-mitigated']).toBe('challenge');
    expect(uzum.seen).toHaveLength(1);
  });

  it('boshqa saytga redirectni kuzatib bormaydi', async () => {
    expect(await send({ url: `${API}/redirect` })).toMatchObject({ status: 302, success: false });
  });

  it("vaqt tugaganda natijasi noma'lum deydi va keyin ishlayveradi", async () => {
    const res = await send({ url: `${API}/slow`, timeoutMs: 1000 });
    expect(res).toMatchObject({ http: 504, error: { code: 'UPSTREAM_TIMEOUT', outcome: 'unknown' } });
    expect((await send({ url: `${API}/shop/` })).success).toBe(true);
  });

  it("aloqa uzilsa GET qayta yuboriladi, POST esa yo'q", async () => {
    const get = await send({ url: `${API}/drop` });
    expect(get).toMatchObject({ http: 502, error: { code: 'UPSTREAM_NETWORK', outcome: 'unknown' } });
    const gets = uzum.seen.length;
    uzum.seen.length = 0;
    await send({ method: 'POST', url: `${API}/drop`, body: '{}' });
    const posts = uzum.seen.length;
    expect(posts).toBe(1);
    expect(gets).toBeGreaterThan(1);
  });
});

describe('sessiyalar', () => {
  const sessions = () => worker.pool.stats.sessions;
  const reset = () => worker.pool.cleanup(Date.now() + 3_600_000);

  it('bitta hisob sessiyasini qayta ishlatadi, Chromiumni qayta ochmaydi', async () => {
    await reset();
    const { launches } = worker.pool.stats;
    for (let i = 0; i < 3; i++) await send({ url: `${API}/shop/`, headers: bearer('t1') });
    expect(sessions()).toBe(1);
    expect(worker.pool.stats.launches).toBe(launches);
  });

  it('hisoblar cookie va tokenlarini aralashtirmaydi', async () => {
    await reset();
    await Promise.all([
      send({ accountId: 'a', url: `${API}/a`, headers: { Cookie: 'sid=AAA; Path=/; HttpOnly' } }),
      send({ accountId: 'b', url: `${API}/b`, headers: { Cookie: 'sid=BBB' } }),
      send({ accountId: 'c', url: `${API}/c`, headers: bearer('CCC') }),
      // accountId adashib ketsa ham boshqa token alohida sessiya oladi
      send({ accountId: 'a', url: `${API}/d`, headers: bearer('DDD') }),
    ]);
    const by = (name: string) => uzum.seen.find((r) => r.path.endsWith(`/${name}`))?.headers;
    expect(by('a')).toMatchObject({ cookie: 'sid=AAA' });
    expect(by('b')).toMatchObject({ cookie: 'sid=BBB' });
    expect(by('c')?.cookie).toBeUndefined();
    expect(by('d')?.cookie).toBeUndefined();
    expect(by('d')?.authorization).toBe('Bearer DDD');
    expect(sessions()).toBe(4);
  });

  it('401 kelganda sessiyani yopadi, yangi token yangi sessiya ochadi', async () => {
    await reset();
    const res = await send({ url: `${API}/expired`, headers: bearer('eski') });
    expect(res).toMatchObject({ http: 200, status: 401, sessionExpired: true });
    expect(sessions()).toBe(0);
    expect((await send({ url: `${API}/shop/`, headers: bearer('yangi') })).success).toBe(true);
    expect(sessions()).toBe(1);
  });

  it('login javobini Set-Cookie bilan qaytaradi va sessiyasini saqlamaydi', async () => {
    await reset();
    const res = await send({
      method: 'POST',
      url: 'https://api-seller.uzum.uz/api/oauth/token',
      headers: { Authorization: 'Basic eA==', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=password',
    });
    expect(JSON.parse(res.body)).toEqual({ access_token: 'yangi' });
    expect(res.headers['set-cookie']).toBe('sid=1; Path=/, x=2; Path=/');
    expect(sessions()).toBe(0);
  });

  it('sessiyalar soni chegaradan oshmaydi', async () => {
    await reset();
    for (let i = 0; i < 8; i++) await send({ accountId: `h${i}`, url: `${API}/shop/` });
    expect(sessions()).toBeLessThanOrEqual(5);
  });

  it("Chromium qulasa o'zi tiklanadi", async () => {
    const { browser } = worker.pool as unknown as { browser: Browser };
    await browser.close();
    expect((await worker.app.inject('/ready')).statusCode).toBe(503);
    expect((await send({ url: `${API}/shop/`, headers: bearer('t1') })).success).toBe(true);
    expect(worker.pool.stats).toMatchObject({ crashes: 1, browserConnected: true });
  });

  it("belgilangan so'rovdan keyin Chromiumni yangilaydi, parallel navbatni saqlaydi", async () => {
    const small = createServer(config({ browserMaxRequests: 3, maxConcurrency: 1 }), uzum.chromiumOptions);
    const results = await Promise.all(Array.from({ length: 5 }, () => send({ url: `${API}/shop/` }, small)));
    expect(results.every((r) => r.success)).toBe(true);
    expect(small.pool.stats).toMatchObject({ launches: 2, crashes: 0 });
    await small.app.close();
  });

  it("navbat to'lsa darhol WORKER_BUSY beradi", async () => {
    const busy = createServer(config({ maxConcurrency: 1, maxQueue: 0 }), uzum.chromiumOptions);
    const results = await Promise.all([1, 2].map(() => send({ url: `${API}/shop/` }, busy)));
    expect(results.map((r) => r.http).sort()).toEqual([200, 503]);
    await busy.app.close();
  });

  it("kabinet sahifasi yopiq bo'lsa so'rov yuborilmaganini aytadi", async () => {
    uzum.originStatus = 500;
    const res = await send({ accountId: 'yopiq', method: 'POST', url: `${API}/shop/`, body: '{}' });
    uzum.originStatus = 200;
    expect(res).toMatchObject({ http: 502, error: { code: 'ORIGIN_UNAVAILABLE', outcome: 'not_sent' } });
    expect(uzum.seen).toHaveLength(0);
  });

  it("kabinet sahifasi Cloudflare tekshiruvini so'rasa 403 qaytaradi, qayta urinmaydi", async () => {
    uzum.originStatus = 403;
    uzum.originHits = 0;
    const res = await send({ accountId: 'tekshiruv', url: `${API}/shop/` });
    uzum.originStatus = 200;
    expect(res).toMatchObject({ http: 200, success: false, status: 403, challenge: true });
    expect(uzum.originHits).toBe(1);
    expect(uzum.seen).toHaveLength(0);
  });
});
