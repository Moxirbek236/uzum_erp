import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AddressInfo } from 'node:net';
import { PrismaModule } from '../../core/prisma/prisma.module';
import { PrismaService } from '../../core/prisma/prisma.service';
import { McpModule } from './mcp.module';

const SHOPS = [
  { id: 88415, shopTitle: 'FOOTZY' },
  { id: 91510, shopTitle: 'ParfumePoint' },
];
const slotFrom = Date.now() + 48 * 3_600_000;

/** Uzum javoblarining haqiqiy kabinetdan olingan shakllari. */
function fakeUzum(state: { booked: boolean; calls: { path: string; body: any }[] }) {
  const invoice = () => ({
    id: 4410330,
    invoiceNumber: 1100044103305,
    dateCreated: '23.12.2026',
    invoiceStatus: { value: 'CREATED', text: 'Yaratilgan' },
    stock: { id: 34, title: 'Fullfilment Markazi', poolSource: 'FULLFILMENT' },
    timeSlotReservation: state.booked ? { timeFrom: slotFrom, timeTo: slotFrom + 3_600_000 } : null,
    totalToStock: 3,
  });
  return (path: string, body: any): { status?: number; json?: any; pdf?: string } => {
    state.calls.push({ path, body });
    if (path === '/api/seller/shop/') return { json: SHOPS };
    if (path.endsWith('/v2/invoice/sku/stocks')) return { json: { payload: { stocks: [{ id: 34 }] } } };
    if (path.endsWith('/v2/invoice/create')) return { status: 201, json: invoice() };
    if (path.endsWith('/time-slot/get')) {
      return {
        json: {
          payload: {
            timeSlots: [
              { timeFrom: slotFrom + 7_200_000, timeTo: slotFrom + 9_000_000 },
              { timeFrom: slotFrom, timeTo: slotFrom + 3_600_000 },
            ],
          },
        },
      };
    }
    if (path.endsWith('/time-slot/set')) {
      state.booked = true;
      return { json: { payload: [] } };
    }
    if (path.endsWith('/getInvoiceProducts')) {
      return { json: [{ productTitle: 'P', skuForInvoiceDtoList: [{ id: 111, quantityToStock: 3 }] }] };
    }
    if (path.endsWith('/printInvoice')) {
      return state.booked
        ? { json: { pdf: Buffer.from('%PDF-invoice').toString('base64') } }
        : { status: 400, json: { errors: [{ code: '003-invoice-time-slot-required', message: 'x' }] } };
    }
    if (path.endsWith('/v3/barcodes/print')) return { pdf: '%PDF-qr' };
    if (path.endsWith('/invoice/4410330')) return { json: invoice() };
    return { status: 404, json: { error: `fake: ${path}` } };
  };
}

describe('MCP server', () => {
  let app: INestApplication;
  let base: string;
  let state: { booked: boolean; calls: { path: string; body: any }[] };
  const realFetch = global.fetch;

  beforeAll(async () => {
    process.env.MCP_API_KEY = 'test-key';
    const module = await Test.createTestingModule({ imports: [PrismaModule, McpModule] })
      .overrideProvider(PrismaService)
      .useValue({ user: { findFirst: async () => ({ uzumToken: 'token' }) } })
      .compile();
    app = module.createNestApplication();
    await app.listen(0);
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    process.env.PUBLIC_BASE_URL = base;
  });

  beforeEach(() => {
    state = { booked: false, calls: [] };
    const uzum = fakeUzum(state);
    global.fetch = (async (input: any, init: any) => {
      const url = new URL(String(input?.url ?? input));
      if (!url.hostname.endsWith('uzum.uz')) return realFetch(input, init);
      const res = uzum(url.pathname, init?.body && JSON.parse(init.body));
      return new Response(res.pdf ?? JSON.stringify(res.json), { status: res.status ?? 200 });
    }) as typeof fetch;
  });

  afterAll(async () => {
    global.fetch = realFetch;
    await app.close();
  });

  const connect = async () => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { Authorization: 'Bearer test-key' } },
      }),
    );
    return client;
  };
  const call = async (name: string, args: object) => {
    const client = await connect();
    const res: any = await client.callTool({ name, arguments: args as any });
    await client.close();
    if (res.isError) throw new Error(res.content[0].text);
    return JSON.parse(res.content[0].text);
  };

  it('kalitsiz so\'rovni rad etadi', async () => {
    const res = await realFetch(`${base}/mcp`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(401);
    const urlKey = await realFetch(`${base}/mcp/test-key`, { method: 'POST', body: '{}' });
    expect(urlKey.status).toBe(401);
  });

  it('barcha vositalarni ko\'rsatadi', async () => {
    const client = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name);
    await client.close();
    expect(names).toEqual(
      expect.arrayContaining([
        'create_invoice', 'get_invoice_documents', 'create_product', 'edit_product',
        'resubmit_blocked_product', 'archive_product', 'update_prices', 'add_products_to_sale',
        'edit_sale_prices', 'set_promotion', 'get_sales_analytics', 'reply_to_review',
      ]),
    );
  });

  it('nakladnoy yaratib, eng yaqin vaqtni bron qiladi va PDF + QR beradi', async () => {
    const result = await call('create_invoice', {
      shop: 'footzy',
      items: [{ skuId: 111, quantity: 3, purchasePrice: 120000 }],
    });
    const set = state.calls.find((c) => c.path.endsWith('/time-slot/set'));
    expect(set?.body.timeFrom).toBe(slotFrom);
    expect(result.stickersTotal).toBe(6);
    expect(await (await realFetch(result.invoicePdfUrl)).text()).toBe('%PDF-invoice');
    expect(await (await realFetch(result.qrPdfUrl)).text()).toBe('%PDF-qr');
  });

  it("ParfumePoint uchun har donaga bitta QR, slotsiz nakladnoyda ogohlantiradi", async () => {
    const result = await call('get_invoice_documents', { shop: 'ParfumePoint', invoiceId: 4410330 });
    expect(result.stickersTotal).toBe(3);
    expect(result.invoicePdfUrl).toBeNull();
    expect(result.warning).toContain('vaqti');
  });

  it("noma'lum do'konda tushunarli xato beradi", async () => {
    await expect(call('list_invoices', { shop: 'yoq' })).rejects.toThrow('FOOTZY, ParfumePoint');
  });

  describe('rasmiy API kaliti bilan', () => {
    let calls: { url: URL; auth: string; body: any }[];
    beforeEach(() => {
      calls = [];
      process.env.UZUM_API_KEYS = 'official-key';
      global.fetch = (async (input: any, init: any) => {
        const url = new URL(String(input?.url ?? input));
        if (!url.hostname.endsWith('uzum.uz')) return realFetch(input, init);
        calls.push({ url, auth: init.headers.Authorization, body: init.body && JSON.parse(init.body) });
        const path = url.pathname.replace('/api/seller-openapi', '');
        const json = (data: any) => new Response(JSON.stringify(data));
        if (path === '/v1/shops') return json([{ id: 88415, name: 'FOOTZY' }]);
        if (path === '/v1/shop/88415/invoice/products') {
          return json([{ skuForInvoiceDtoList: [{ id: 111, quantityToStock: 60 }] }]);
        }
        if (path.endsWith('/barcodes/print')) return new Response('%PDF-labels');
        if (path === '/v1/product/shop/88415') {
          return json({ productList: [{ productId: 5, skuList: [{ skuId: 111, skuFullTitle: 'S', price: 100 }] }] });
        }
        if (path.endsWith('/sendPriceData')) return new Response('');
        return new Response('<title>Just a moment...</title>', { status: 403 });
      }) as typeof fetch;
    });
    afterEach(() => {
      delete process.env.UZUM_API_KEYS;
    });

    it("yorliqlarni chiqaradi, kabinet yopiq bo'lsa PDF haqida ogohlantiradi", async () => {
      const result = await call('get_invoice_documents', { shop: 'FOOTZY', invoiceId: 9 });
      expect(result.stickersTotal).toBe(120);
      expect(result.invoicePdfUrl).toBeNull();
      expect(result.warning).toContain('kabinetdan');
      expect(await (await realFetch(result.qrPdfUrl)).text()).toBe('%PDF-labels');
      const print = calls.find((c) => c.url.pathname.endsWith('/barcodes/print'));
      expect(print?.auth).toBe('official-key');
      expect(print?.body.data.map((d: any) => d.amount)).toEqual([100, 20]);
    });

    it("narxni rasmiy API orqali o'zgartiradi, fullPrice'siz rad etadi", async () => {
      const args = { shop: 'FOOTZY', productId: 5 };
      await expect(call('update_prices', { ...args, prices: [{ skuId: 111, price: 90 }] })).rejects.toThrow('fullPrice');
      await call('update_prices', { ...args, prices: [{ skuId: 111, price: 90, fullPrice: 200 }] });
      expect(calls.at(-1)?.body).toEqual({
        productId: 5,
        skuList: [{ skuId: 111, skuTitle: 'S', fullPrice: 200, sellPrice: 90 }],
      });
    });
  });
});
