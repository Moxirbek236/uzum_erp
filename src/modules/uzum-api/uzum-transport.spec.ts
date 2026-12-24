import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { UzumClient } from './uzum-client.service';
import { UzumOpenApi } from './uzum-open-api.service';
import { uzumFetch, UzumTransportError } from './uzum-transport';

const URL_ = 'https://api.uzum.uz/api/seller/shop/';

describe('uzumFetch', () => {
  const realFetch = global.fetch;
  const env = { ...process.env };
  let server: Server;
  let calls: { auth?: string; body: any }[];
  let reply: { status?: number; json: any };
  let direct: string[];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        calls.push({ auth: req.headers.authorization, body: JSON.parse(raw) });
        res.writeHead(reply.status ?? 200, {
          'content-type': 'application/json',
        });
        res.end(JSON.stringify(reply.json));
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
  });
  afterAll(() => server.close());

  beforeEach(() => {
    calls = [];
    direct = [];
    const { port } = server.address() as AddressInfo;
    process.env.UZUM_TRANSPORT = 'browser';
    process.env.UZUM_BROWSER_WORKER_URL = `http://127.0.0.1:${port}`;
    process.env.UZUM_BROWSER_WORKER_SECRET = 'sirli-kalit';
    // Uzumga to'g'ridan-to'g'ri ketgan so'rovlar tarmoqqa chiqmaydi, faqat qayd etiladi
    global.fetch = ((input: any, init: any) => {
      const url = new URL(String(input));
      if (url.hostname === '127.0.0.1') return realFetch(input, init);
      direct.push(url.href);
      return Promise.resolve(new Response('[]'));
    }) as typeof fetch;
  });
  afterEach(() => {
    process.env = { ...env };
    global.fetch = realFetch;
  });

  const ok = (body: string, over = {}) => ({
    json: {
      success: true,
      status: 200,
      headers: { 'content-type': 'application/json' },
      bodyEncoding: 'utf8',
      body,
      ...over,
    },
  });
  const client = (token = 'tok') =>
    new UzumClient(
      { user: { findFirst: async () => ({ uzumToken: token }) } } as any,
      {} as any,
    );

  it("standart holatda to'g'ridan-to'g'ri ishlaydi, worker'ga tegmaydi", async () => {
    for (const mode of [undefined, 'direct']) {
      if (mode) process.env.UZUM_TRANSPORT = mode;
      else delete process.env.UZUM_TRANSPORT;
      await uzumFetch(URL_);
    }
    expect(direct).toEqual([URL_, URL_]);
    expect(calls).toHaveLength(0);
  });

  it("UzumClient so'rovini worker orqali yuboradi va javobni o'zgarmagan holda qaytaradi", async () => {
    reply = ok('{"payload":[1]}');
    await expect(
      client().post('/seller/x', { a: 1 }, { page: 0 }),
    ).resolves.toEqual({ payload: [1] });

    expect(direct).toHaveLength(0);
    expect(calls[0].auth).toBe('Bearer sirli-kalit');
    expect(calls[0].body).toMatchObject({
      method: 'POST',
      url: 'https://api.uzum.uz/api/seller/x?page=0',
      body: '{"a":1}',
      timeoutMs: 30000,
      headers: {
        Authorization: 'Bearer tok',
        'Content-Type': 'application/json',
      },
    });
    expect(Object.keys(calls[0].body.headers)).not.toEqual(
      expect.arrayContaining(['User-Agent']),
    );
  });

  it("har bir tokenga alohida hisob, hisob nomida token ko'rinmaydi", async () => {
    reply = ok('{}');
    for (const token of ['tok-1', 'tok-1', 'sid=2'])
      await client(token).get('/seller/x');
    const [a, b, c] = calls.map((call) => call.body);
    expect(a.accountId).toBe(b.accountId);
    expect(c.accountId).not.toBe(a.accountId);
    expect(a.accountId).not.toContain('tok-1');
    expect(c.headers.Cookie).toBe('sid=2');
  });

  it('PDF baytlarini buzmaydi', async () => {
    const pdf = Buffer.from([0x25, 0x50, 0x00, 0xff]);
    reply = ok(pdf.toString('base64'), { bodyEncoding: 'base64' });
    await expect(
      client().request('GET', '/seller/pdf', { binary: true }),
    ).resolves.toEqual(pdf);
  });

  it('Cloudflare 403 ni bloklash xatosi sifatida beradi va keyin bir muddat bezovta qilmaydi', async () => {
    reply = {
      json: {
        success: false,
        status: 403,
        headers: {},
        body: '',
        challenge: true,
      },
    };
    const uzum = client();
    await expect(uzum.get('/seller/x')).rejects.toMatchObject({
      status: 403,
      code: 'network-blocked',
    });
    await expect(uzum.get('/seller/x')).rejects.toMatchObject({
      code: 'network-blocked',
    });
    expect(calls).toHaveLength(1);
  });

  it("worker o'chiq bo'lsa aniq xato beradi va to'g'ridan-to'g'ri yubormaydi", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) =>
      closed.listen(0, '127.0.0.1', resolve),
    );
    const { port } = closed.address() as AddressInfo;
    await new Promise((resolve) => closed.close(resolve));
    process.env.UZUM_BROWSER_WORKER_URL = `http://127.0.0.1:${port}`;
    const err = await uzumFetch(URL_, { method: 'POST', body: '{}' }).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(UzumTransportError);
    expect(err).toMatchObject({ code: 'WORKER_UNAVAILABLE', maybeSent: false });
    expect(direct).toHaveLength(0);

    delete process.env.UZUM_BROWSER_WORKER_URL;
    await expect(uzumFetch(URL_)).rejects.toMatchObject({
      code: 'WORKER_NOT_CONFIGURED',
    });
  });

  it("yozuvchi amal natijasi noma'lum bo'lsa ogohlantiradi va takrorlamaydi", async () => {
    reply = {
      status: 504,
      json: {
        success: false,
        error: {
          code: 'UPSTREAM_TIMEOUT',
          message: 'Uzum javob bermadi',
          outcome: 'unknown',
        },
      },
    };
    const err = await uzumFetch(URL_, { method: 'POST', body: '{}' }).catch(
      (e) => e,
    );
    expect(err).toMatchObject({ code: 'UPSTREAM_TIMEOUT', maybeSent: true });
    expect(err.message).toContain('kabinetdan tekshiring');
    expect(calls).toHaveLength(1);
  });

  it("204 javobni ham o'qiydi", async () => {
    reply = { json: { success: true, status: 204, headers: {}, body: '' } };
    expect((await uzumFetch(URL_)).status).toBe(204);
  });

  it("rasmiy OpenAPI browser rejimida ham Chromiumdan o'tmaydi", async () => {
    process.env.UZUM_OPENAPI_KEY = 'kalit';
    await expect(new UzumOpenApi().shops()).resolves.toEqual([]);
    await uzumFetch('https://api-seller.uzum.uz/api/seller-openapi/v1/shops');
    expect(direct).toHaveLength(2);
    expect(calls).toHaveLength(0);
  });
});
