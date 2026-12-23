import { Injectable } from '@nestjs/common';
import { UzumClient } from './uzum-client.service';

export interface SalePriceOptions {
  /** Joriy narxdan chegirma foizi. Berilmasa Uzum tavsiya qilgan narx olinadi. */
  discountPercent?: number;
  /** Chegirma bundan katta chiqsa SKU o'tkazib yuboriladi. */
  maxDiscountPercent: number;
}

export interface SaleSkuPrice {
  skuId: number;
  newSalePrice: number;
}

/** Bugun faol aksiyalar ichidan davomiyligi eng uzuni. */
export function longestActiveSale(sales: any[]): any | undefined {
  const duration = (s: any) => Date.parse(s.finishDate) - Date.parse(s.startDate);
  return sales
    .filter((s) => s.status === 'ACTIVE')
    .sort((a, b) => duration(b) - duration(a) || Date.parse(b.finishDate) - Date.parse(a.finishDate))[0];
}

/** SKU uchun aksiya narxi; shartga mos kelmasa sababi qaytadi. */
export function salePrice(
  sku: { currentSellPrice: number; recommendedPrice: number },
  options: SalePriceOptions,
): { price: number } | { skip: string } {
  const wanted =
    options.discountPercent === undefined
      ? sku.recommendedPrice
      : Math.floor(sku.currentSellPrice * (1 - options.discountPercent / 100));
  // Uzum tavsiya narxidan yuqorisini qabul qilmaydi
  const price = Math.min(wanted, sku.recommendedPrice);
  const discount = (1 - price / sku.currentSellPrice) * 100;
  if (discount > options.maxDiscountPercent) {
    return { skip: `kerakli chegirma ${Math.round(discount)}%, chegara ${options.maxDiscountPercent}%` };
  }
  return { price };
}

/** Aksiyalar taqvimi va "Targ'ib qilish" (CPO) amallari. */
@Injectable()
export class UzumMarketingApi {
  constructor(private readonly uzum: UzumClient) {}

  private salePath(shopId: number, saleId: number, rest = '') {
    return `/seller/shop/${shopId}/marketing/sales/${saleId}${rest}`;
  }

  async activeSales(shopId: number): Promise<any[]> {
    const res = await this.uzum.get(`/seller/shop/${shopId}/marketing/sales`, { page: 0, size: 100 });
    return (res.payload ?? []).filter((s: any) => s.status !== 'COMPLETED');
  }

  async saleDetails(shopId: number, saleId: number): Promise<any> {
    return (await this.uzum.get(this.salePath(shopId, saleId))).payload;
  }

  saleProducts(shopId: number, saleId: number): Promise<any[]> {
    return this.allPages(this.salePath(shopId, saleId, '/products'));
  }

  suitableProducts(shopId: number, saleId: number): Promise<any[]> {
    return this.allPages(this.salePath(shopId, saleId, '/suitable-products'));
  }

  private async allPages(path: string): Promise<any[]> {
    const items: any[] = [];
    for (let page = 0; ; page++) {
      const { payload } = await this.uzum.get(path, { page, size: 50 });
      items.push(...(payload?.content ?? []));
      if (page + 1 >= (payload?.totalPages ?? 0)) return items;
    }
  }

  /** Aksiyaga mos barcha (yoki ko'rsatilgan) mahsulotlarni qo'shadi. dryRun faqat rejani qaytaradi. */
  async addToSale(
    shopId: number,
    saleId: number | undefined,
    options: SalePriceOptions & { productIds?: number[]; dryRun: boolean },
  ) {
    const sales = await this.activeSales(shopId);
    const sale = saleId ? sales.find((s) => s.id === saleId) : longestActiveSale(sales);
    if (!sale) throw new Error('Faol aksiya topilmadi.');

    const suitable = (await this.suitableProducts(shopId, sale.id)).filter(
      (p) => !options.productIds || options.productIds.includes(p.productId),
    );

    const added: any[] = [];
    const skipped: any[] = [];
    for (const product of suitable) {
      const title = product.title?.uz;
      try {
        const { payload: skus } = await this.uzum.get(
          this.salePath(shopId, sale.id, `/suitable-products/${product.productId}/sku`),
        );
        const skuList: SaleSkuPrice[] = [];
        const prices: any[] = [];
        for (const sku of skus) {
          const result = salePrice(sku, options);
          if ('skip' in result) {
            skipped.push({ productId: product.productId, title, sku: sku.skuTitle, reason: result.skip });
            continue;
          }
          skuList.push({ skuId: sku.skuId, newSalePrice: result.price });
          prices.push({ sku: sku.skuTitle, from: sku.currentSellPrice, to: result.price });
        }
        if (!skuList.length) continue;
        if (!options.dryRun) await this.addProduct(shopId, sale.id, product.productId, skuList);
        added.push({ productId: product.productId, title, prices });
      } catch (err: any) {
        skipped.push({ productId: product.productId, title, reason: err.message });
      }
    }

    return {
      dryRun: options.dryRun,
      sale: { id: sale.id, title: sale.title, startDate: sale.startDate, finishDate: sale.finishDate },
      alreadyInSale: sale.involvedProductsCount,
      added,
      skipped,
    };
  }

  private addProduct(shopId: number, saleId: number, productId: number, skuList: SaleSkuPrice[]) {
    return this.uzum.post(this.salePath(shopId, saleId, '/products'), {
      products: [{ productId, skuList }],
    });
  }

  removeFromSale(shopId: number, saleId: number, productId: number) {
    return this.uzum.request('DELETE', this.salePath(shopId, saleId, `/products/${productId}`));
  }

  /**
   * Uzumda aksiyadagi narxni to'g'ridan-to'g'ri o'zgartirish yo'q: mahsulot chiqarilib,
   * yangi narx bilan qaytariladi. Qaytarish o'xshamasa eski narxlar tiklanadi.
   */
  async editSalePrices(shopId: number, saleId: number, productId: number, prices: SaleSkuPrice[]) {
    const product = (await this.saleProducts(shopId, saleId)).find((p) => p.productId === productId);
    if (!product) throw new Error('Mahsulot bu aksiyada qatnashmayapti.');

    const before: SaleSkuPrice[] = product.skuList.map((s: any) => ({
      skuId: s.skuId,
      newSalePrice: s.salePrice,
    }));
    for (const { skuId, newSalePrice } of prices) {
      const sku = product.skuList.find((s: any) => s.skuId === skuId);
      if (!sku) throw new Error(`${skuId} SKU bu aksiyada yo'q.`);
      if (newSalePrice > sku.maxSuitablePrice) {
        throw new Error(`${sku.skuTitle}: aksiya narxi ${sku.maxSuitablePrice} so'mdan oshmasligi kerak.`);
      }
    }
    const after = before.map((b) => prices.find((p) => p.skuId === b.skuId) ?? b);

    await this.removeFromSale(shopId, saleId, productId);
    try {
      await this.addProduct(shopId, saleId, productId, after);
    } catch (err: any) {
      await this.addProduct(shopId, saleId, productId, before).catch((rollback: any) => {
        throw new Error(
          `DIQQAT: mahsulot aksiyadan chiqib qoldi. Yangi narx: ${err.message}. Eski narx: ${rollback.message}`,
        );
      });
      throw new Error(`Yangi narxlar qabul qilinmadi, eskilari tiklandi: ${err.message}`);
    }
    return { saleId, productId, before, after };
  }

  // --------------------------------------------------------- targ'ib qilish

  async promotions(shopId: number, activeOnly = false): Promise<any[]> {
    const items: any[] = [];
    const dateTo = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tashkent' });
    for (let page = 0; page < 50; page++) {
      const { payload } = await this.uzum.post(
        '/seller/cpo/advertisements/search',
        { page, size: 50, activeOnly, dateTo },
        { requiresAttentionLimit: 20 },
      );
      const batch: any[] = payload?.advertisements ?? [];
      items.push(...batch);
      if (batch.length < 50) break;
    }
    return items.filter((ad) => ad.shopId === shopId);
  }

  async setPromotion(
    shopId: number,
    productIds: number[],
    change: { status?: 'ACTIVE' | 'PAUSED'; commissionPercentage?: number },
  ) {
    let ads = await this.promotions(shopId);
    const missing = productIds.filter((id) => !ads.some((ad) => ad.productId === id));
    if (missing.length && change.status !== 'PAUSED') {
      await this.uzum.post('/seller/cpo/advertisements/create', {
        ownerSellerId: await this.sellerId(shopId),
        cpoAdvertisements: missing.map((productId) => ({ productId, shopId })),
      });
      ads = await this.promotions(shopId);
    }

    const results = [];
    for (const productId of productIds) {
      const ad = ads.find((a) => a.productId === productId);
      if (!ad) {
        results.push({ productId, ok: false, error: "Targ'ibot topilmadi" });
        continue;
      }
      const update = {
        ...(change.status && change.status !== ad.status ? { status: change.status } : {}),
        ...(change.commissionPercentage && change.commissionPercentage !== ad.commissionPercentage
          ? { commissionPercentage: change.commissionPercentage }
          : {}),
      };
      try {
        if (Object.keys(update).length) {
          await this.uzum.request('PUT', `/seller/cpo/advertisements/shop/${shopId}/adv/${ad.id}`, {
            body: { ...update, version: ad.version },
          });
        }
        results.push({
          productId,
          ok: true,
          status: update.status ?? ad.status,
          commissionPercentage: update.commissionPercentage ?? ad.commissionPercentage,
        });
      } catch (err: any) {
        results.push({ productId, ok: false, error: err.message });
      }
    }
    return results;
  }

  private async sellerId(shopId: number): Promise<number> {
    const { payload } = await this.uzum.get('/seller/cpo/shops');
    const seller = payload.sellers.find((s: any) => s.shops.some((x: any) => x.shopId === shopId));
    if (!seller) throw new Error("Bu do'kon uchun targ'ibot yoqilmagan.");
    return seller.sellerId;
  }
}
