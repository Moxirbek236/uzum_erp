import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { uzumFetch } from '../../src/modules/uzum-api/uzum-transport.js';
import { loadConfig } from '../src/config.js';
import { createServer, type WorkerServer } from '../src/server.js';
import { FakeUzum } from './fake-uzum.js';

/** ERP'ning haqiqiy transport kodi haqiqiy worker va Chromium orqali soxta Uzumga boradi. */
const SECRET = 'contract-secret-contract-secret-32';
const API = 'https://api.uzum.uz/api/seller';
const uzum = new FakeUzum();
let worker: WorkerServer;

beforeAll(async () => {
  await uzum.start();
  worker = createServer(
    loadConfig({ ...process.env, WORKER_SECRET: SECRET, LOG_LEVEL: 'silent' }),
    uzum.chromiumOptions,
  );
  await worker.app.listen({ host: '127.0.0.1', port: 0 });
  process.env.UZUM_TRANSPORT = 'browser';
  process.env.UZUM_BROWSER_WORKER_URL = `http://127.0.0.1:${(worker.app.server.address() as AddressInfo).port}`;
  process.env.UZUM_BROWSER_WORKER_SECRET = SECRET;
});
afterAll(async () => {
  await worker.app.close();
  uzum.stop();
});

const auth = { Authorization: 'Bearer t' };

it("JSON, PDF, 401 va Cloudflare javoblari ERP'ga oddiy Response bo'lib keladi", async () => {
  const json = await uzumFetch(`${API}/x`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json', 'User-Agent': 'x', Origin: 'https://seller.uzum.uz' },
    body: '{"a":1}',
  });
  expect(json.ok).toBe(true);
  expect(await json.json()).toMatchObject({ echo: '{"a":1}' });

  const pdf = await uzumFetch(`${API}/pdf`, { headers: auth });
  expect(
    Buffer.from(await pdf.arrayBuffer())
      .subarray(0, 4)
      .toString(),
  ).toBe('%PDF');

  expect((await uzumFetch(`${API}/expired`, { headers: auth })).status).toBe(401);

  const blocked = await uzumFetch(`${API}/challenge`, { headers: auth });
  expect(blocked.status).toBe(403);
  expect(blocked.headers.get('cf-mitigated')).toBe('challenge');
});

it("ruxsatsiz manzil va noto'g'ri kalit aniq xato beradi", async () => {
  await expect(uzumFetch('https://api.uzum.uz/api/admin')).rejects.toMatchObject({
    code: 'TARGET_NOT_ALLOWED',
    maybeSent: false,
  });
  process.env.UZUM_BROWSER_WORKER_SECRET = 'xato';
  await expect(uzumFetch(`${API}/x`)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  process.env.UZUM_BROWSER_WORKER_SECRET = SECRET;
});
