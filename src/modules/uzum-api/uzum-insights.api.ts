import { Injectable } from '@nestjs/common';
import { SalesGrouping, salesFromOrders } from './sales-report';
import { UzumClient } from './uzum-client.service';
import { UzumOpenApi } from './uzum-open-api.service';


const SALES_MEASURES = {
  revenue: 'Sales.gmv_purchased_after_returns_measure',
  orders: 'Sales.orders_nuber', // Uzumdagi nomi shunday
  itemsSold: 'Sales.item_sold_number',
  afterCommission: 'Sales.seller_profit', // komissiyadan keyingi summa, tannarx ayirilmagan
};

/** Do'konlar, sharhlar, moliya va savdo analitikasi. */
@Injectable()
export class UzumInsightsApi {
  constructor(
    private readonly uzum: UzumClient,
    private readonly openApi: UzumOpenApi,
  ) {}

  async shops(): Promise<{ id: number; title: string }[]> {
    if (this.openApi.enabled) return this.openApi.shops();
    const shops = await this.uzum.get<any[]>('/seller/shop/');
    return shops.map((s) => ({ id: s.id, title: s.shopTitle }));
  }

  /** Do'konni ID yoki nomi bo'yicha topadi. */
  async shop(idOrTitle: string): Promise<{ id: number; title: string }> {
    const shops = await this.shops();
    const wanted = idOrTitle.trim().toLowerCase();
    const shop = shops.find((s) => String(s.id) === wanted || s.title.toLowerCase() === wanted);
    if (!shop) {
      throw new Error(`"${idOrTitle}" do'koni topilmadi. Mavjud: ${shops.map((s) => s.title).join(', ')}`);
    }
    return shop;
  }

  // ----------------------------------------------------------------- sharhlar

  async reviews(shopId: number, filter: 'ALL' | 'NO_REPLY', page = 0, size = 20): Promise<any[]> {
    const res = await this.uzum.post(
      '/seller/product-reviews',
      { filter, shopIds: [shopId] },
      { page, size },
    );
    return res.payload ?? [];
  }

  replyToReview(reviewId: number, content: string) {
    return this.uzum.post('/seller/product-reviews/reply/create', [{ reviewId, content }]);
  }

  // ------------------------------------------------------------------- moliya

  balance(shopId: number) {
    return this.uzum.get('/v1/seller/finance/balance', { shopIds: shopId });
  }

  expenses(shopId: number, page = 0, size = 50): Promise<any> {
    if (this.openApi.enabled) return this.openApi.expenses(shopId, page, size);
    return this.uzum.get('/v1/seller/finance/expenses', { shopIds: shopId, page, size });
  }

  async orders(shopId: number, page = 0, size = 50) {
    if (this.openApi.enabled) return this.openApi.orders(shopId, page, size);
    return this.uzum.get('/v1/seller/finance/orders', { shopIds: shopId, page, size });
  }

  async productStatistics(shopId: number) {
    const res = await this.uzum.get(`/seller/shop/${shopId}/product/products-statistic`);
    return Object.fromEntries(res.statisticResultList.map((s: any) => [s.type, s.count]));
  }

  // -------------------------------------------------------------------- savdo

  async sales(shopId: number, dateFrom: string, dateTo: string, groupBy: SalesGrouping) {
    if (this.openApi.enabled) {
      const start = Date.parse(`${dateFrom}T00:00:00+05:00`);
      const end = Date.parse(`${dateTo}T23:59:59.999+05:00`);
      return salesFromOrders(await this.openApi.allOrders(shopId, start, end), groupBy);
    }
    const byTime = groupBy === 'day' || groupBy === 'week' || groupBy === 'month';
    const query = {
      timezone: 'Asia/Tashkent',
      measures: Object.values(SALES_MEASURES),
      dimensions: groupBy === 'product' ? ['Sales.product_id'] : [],
      timeDimensions: [
        {
          dimension: 'Sales.created_at',
          dateRange: [dateFrom, dateTo],
          ...(byTime ? { granularity: groupBy } : {}),
        },
      ],
      filters: [{ member: 'Sales.shop_id', operator: 'equals', values: [String(shopId)] }],
    };
    const res = await this.uzum.request('GET', '/load', {
      api: 'analytics',
      query: { query: JSON.stringify(query), queryType: 'multi' },
    });

    const rows = (res.results?.[0]?.data ?? []).map((row: any) => ({
      ...(byTime ? { date: String(row[`Sales.created_at.${groupBy}`]).slice(0, 10) } : {}),
      ...(groupBy === 'product' ? { productId: Number(row['Sales.product_id']) } : {}),
      ...Object.fromEntries(
        Object.entries(SALES_MEASURES).map(([name, measure]) => [name, Number(row[measure] ?? 0)]),
      ),
    }));
    if (groupBy === 'product') rows.sort((a: any, b: any) => b.revenue - a.revenue);
    return rows;
  }
}
