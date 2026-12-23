import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { UzumApiError } from './uzum-client.service';

const PAGE_SIZE = 100;
const REQUEST_GAP_MS = 350;
const MAX_429_RETRIES = 4;
const SHOPS_TTL_MS = 10 * 60 * 1000;
const MAX_LABELS_PER_ROW = 100;
const MAX_LABEL_ROWS = 100;

type Query = Record<string, string | number | undefined>;

/**
 * Uzumning rasmiy seller OpenAPI'si (kabinetdagi "API kalitlari").
 * Hujjat: https://api-seller.uzum.uz/api/seller-openapi/swagger/api-docs
 */
@Injectable()
export class UzumOpenApi implements OnApplicationBootstrap {
  private readonly logger = new Logger(UzumOpenApi.name);
  private readonly base = `${process.env.UZUM_SELLER_API_BASE || 'https://api-seller.uzum.uz'}/api/seller-openapi`;

  private queue: Promise<unknown> = Promise.resolve();
  private shopsCache?: { shops: { id: number; title: string }[]; expiresAt: number };

  private get key(): string {
    const raw = process.env.UZUM_OPENAPI_KEY || process.env.UZUM_API_KEYS || '';
    const key = raw.trim().replace(/^["']|["']$/g, '').replace(/^Bearer\s+/i, '');
    // Kalit 32 baytning base64 yozuvi: nusxalashda oxirgi "=" ko'pincha tushib qoladi
    return /^[A-Za-z0-9+/]{43}$/.test(key) ? `${key}=` : key;
  }

  get enabled(): boolean {
    return this.key !== '';
  }

  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    if (!this.enabled) {
      this.logger.warn("Uzum OpenAPI kaliti yo'q (UZUM_OPENAPI_KEY yoki UZUM_API_KEYS)");
      return;
    }
    try {
      const shops = await this.shops();
      this.logger.log(`Uzum OpenAPI ishlayapti: ${shops.map((s) => s.title).join(', ')}`);
    } catch (err: any) {
      // Kalitning o'zi emas, faqat shakli: noto'g'ri nusxalanganini shundan bilsa bo'ladi
      const parts = this.key.split(/[\s,;]+/).map((part) => part.length);
      this.logger.error(`Uzum OpenAPI: ${err.message} (kalit uzunligi: ${parts.join(' + ')}, kutilgani 44)`);
    }
  }

  async shops(): Promise<{ id: number; title: string }[]> {
    if (this.shopsCache && this.shopsCache.expiresAt > Date.now()) return this.shopsCache.shops;
    const data = await this.json<any[]>('GET', '/v1/shops');
    const shops = data.map((s) => ({ id: s.id, title: s.name }));
    this.shopsCache = { shops, expiresAt: Date.now() + SHOPS_TTL_MS };
    return shops;
  }

  products(shopId: number, query: Query): Promise<any> {
    return this.json('GET', `/v1/product/shop/${shopId}`, {
      sortBy: 'ID',
      order: 'DESC',
      ...query,
    });
  }

  async product(shopId: number, productId: number): Promise<any> {
    for (let page = 0; ; page++) {
      const { productList = [] } = await this.products(shopId, { page, size: PAGE_SIZE });
      const found = productList.find((p: any) => p.productId === productId);
      if (found) return found;
      if (productList.length < PAGE_SIZE) throw new Error(`${productId} mahsuloti topilmadi.`);
    }
  }

  sendPrices(
    shopId: number,
    productId: number,
    skuList: { skuId: number; skuTitle: string; fullPrice: number; sellPrice: number }[],
  ): Promise<unknown> {
    return this.json('POST', `/v1/product/${shopId}/sendPriceData`, {}, { productId, skuList });
  }

  invoices(shopId: number, page: number, size: number): Promise<any[]> {
    return this.json('GET', `/v1/shop/${shopId}/invoice`, { page, size });
  }

  invoiceProducts(shopId: number, invoiceId: number): Promise<any[]> {
    return this.json('GET', `/v1/shop/${shopId}/invoice/products`, { invoiceId });
  }

  orders(shopId: number, page: number, size: number, dateFrom?: number, dateTo?: number): Promise<any> {
    return this.json('GET', '/v1/finance/orders', { shopIds: shopId, page, size, dateFrom, dateTo });
  }

  async allOrders(shopId: number, dateFrom: number, dateTo: number): Promise<any[]> {
    const items: any[] = [];
    for (let page = 0; ; page++) {
      const { orderItems = [] } = await this.orders(shopId, page, PAGE_SIZE, dateFrom, dateTo);
      items.push(...orderItems);
      if (orderItems.length < PAGE_SIZE) break;
    }
    return items.filter((i) => i.date >= dateFrom && i.date <= dateTo);
  }

  async expenses(shopId: number, page: number, size: number): Promise<any[]> {
    const res = await this.json('GET', '/v1/finance/expenses', { shopIds: shopId, page, size });
    return res.payload?.payments ?? [];
  }

  async printLabels(
    shopId: number,
    rows: { skuId: number; amount: number; barcodeTypeId: number }[],
  ): Promise<Buffer> {
    const data = rows.flatMap((row) => {
      const parts = [];
      for (let left = row.amount; left > 0; left -= MAX_LABELS_PER_ROW) {
        parts.push({ ...row, amount: Math.min(left, MAX_LABELS_PER_ROW) });
      }
      return parts;
    });
    if (data.length > MAX_LABEL_ROWS) {
      throw new Error(`Bir martada ${MAX_LABEL_ROWS} tagacha SKU yorlig'ini chiqarish mumkin, sizda ${data.length}.`);
    }
    const res = await this.send('POST', `/v1/product/shop/${shopId}/barcodes/print`, {}, { data });
    return Buffer.from(await res.arrayBuffer());
  }

  private async json<T = any>(method: string, path: string, query: Query = {}, body?: unknown): Promise<T> {
    const text = await (await this.send(method, path, query, body)).text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** Uzum soniyalik limit qo'ygan, shuning uchun so'rovlar bittadan, oraliq bilan ketadi. */
  private send(method: string, path: string, query: Query, body?: unknown): Promise<Response> {
    const result = this.queue.then(() => this.request(method, path, query, body));
    this.queue = result
      .catch(() => undefined)
      .then(() => new Promise((resolve) => setTimeout(resolve, REQUEST_GAP_MS)));
    return result;
  }

  private async request(method: string, path: string, query: Query, body?: unknown): Promise<Response> {
    const url = new URL(this.base + path);
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, {
        method,
        headers: {
          Accept: '*/*',
          Authorization: this.key, // hujjatga ko'ra "Bearer" so'zisiz
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
      if (res.ok) return res;
      if (res.status === 429 && attempt < MAX_429_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
        continue;
      }
      const text = await res.text().catch(() => '');
      let message = `HTTP ${res.status}`;
      try {
        const data = JSON.parse(text);
        message = data.errors?.[0]?.message || data.message || data.error || message;
      } catch {
        // JSON emas: holat kodi yetarli
      }
      if (res.status === 429) message = "so'rovlar limiti tugadi, birozdan keyin urinib ko'ring (HTTP 429)";
      if (res.status === 401) message = "API kaliti noto'g'ri yoki bekor qilingan (HTTP 401)";
      throw new UzumApiError(res.status, `Uzum OpenAPI: ${message}`);
    }
  }
}
