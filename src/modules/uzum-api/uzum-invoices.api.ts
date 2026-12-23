import { Injectable, Logger } from '@nestjs/common';
import { BLOCKED_CODE, UzumApiError, UzumClient } from './uzum-client.service';
import { UzumOpenApi } from './uzum-open-api.service';
import { needsAutoSlot, pickSlots, TimeSlot } from './slot-picker';

export interface InvoiceItemInput {
  skuId: number;
  quantity: number;
  purchasePrice?: number;
}

export interface InvoiceDocuments {
  invoiceId: number;
  invoicePdf: Buffer | null;
  qrPdf: Buffer;
  stickersPerItem: number;
  stickersTotal: number;
  warning?: string;
}

const envNumber = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return process.env[name] && Number.isFinite(value) ? value : fallback;
};

/** FBO ta'minlash (nakladnoy) amallari. */
@Injectable()
export class UzumInvoicesApi {
  private readonly logger = new Logger(UzumInvoicesApi.name);

  constructor(
    private readonly uzum: UzumClient,
    private readonly openApi: UzumOpenApi,
  ) {}

  /** Bitta donaga yopishtiriladigan QR soni: FOOTZY - 2, qolganlari (ParfumePoint) - 1. */
  stickersPerItem(shopTitle: string): number {
    return shopTitle.trim().toUpperCase() === 'FOOTZY' ? 2 : 1;
  }

  list(shopId: number, page = 0, size = 20): Promise<any[]> {
    if (this.openApi.enabled) return this.openApi.invoices(shopId, page, size);
    return this.uzum.get(`/seller/shop/${shopId}/invoice`, { page, size });
  }

  async get(shopId: number, invoiceId: number): Promise<any> {
    if (this.openApi.enabled) {
      for (let page = 0; page < 20; page++) {
        const invoices = await this.openApi.invoices(shopId, page, 50);
        const found = invoices.find((i) => i.id === invoiceId);
        if (found) return found;
        if (invoices.length < 50) break;
      }
      throw new Error(`#${invoiceId} nakladnoy topilmadi.`);
    }
    return this.uzum.get(`/seller/shop/${shopId}/invoice/${invoiceId}`);
  }

  products(shopId: number, invoiceId: number): Promise<any[]> {
    if (this.openApi.enabled) return this.openApi.invoiceProducts(shopId, invoiceId);
    return this.uzum.get(`/seller/shop/${shopId}/invoice/getInvoiceProducts`, { invoiceId });
  }

  searchSkus(shopId: number, search = '', page = 0, size = 20): Promise<any> {
    return this.uzum.get(`/seller/shop/${shopId}/v2/invoice/sku-list`, { page, size, search });
  }

  async create(shopId: number, items: InvoiceItemInput[]): Promise<any> {
    const skuList = [];
    for (const item of items) {
      const purchasePrice = item.purchasePrice ?? (await this.lastPurchasePrice(shopId, item.skuId));
      if (!purchasePrice) {
        throw new Error(`SKU ${item.skuId} uchun tannarx (purchasePrice) topilmadi, uni ko'rsating.`);
      }
      skuList.push({ skuId: item.skuId, quantityToStock: item.quantity, purchasePrice });
    }

    const stocks = await this.uzum.post(`/seller/shop/${shopId}/v2/invoice/sku/stocks`, {
      skuList: skuList.map(({ skuId }) => ({ skuId })),
    });
    const stock = stocks?.payload?.stocks?.[0];
    if (!stock) throw new Error('Bu SKUlarni qabul qiladigan ombor topilmadi.');

    return this.uzum.post(`/seller/shop/${shopId}/v2/invoice/create`, { stockId: stock.id, skuList });
  }

  private async lastPurchasePrice(shopId: number, skuId: number): Promise<number | null> {
    const { productList = [] } = await this.uzum.get(`/seller/shop/${shopId}/product/getProducts`, {
      page: 0,
      size: 1000,
      filter: 'ALL',
      sortBy: 'id',
      searchQuery: '',
      order: 'descending',
    });
    const sku = productList.flatMap((p: any) => p.skuList ?? []).find((s: any) => s.skuId === skuId);
    if (!sku) throw new Error(`SKU ${skuId} bu do'konda topilmadi.`);
    if (sku.purchasePrice) return sku.purchasePrice;

    // Nakladnoy qidiruvi SKU ID bilan ishlamaydi, shtrix-kod bilan ishlaydi
    const { skuList = [] } = await this.searchSkus(shopId, String(sku.barcode));
    return skuList.find((s: any) => s.skuId === skuId)?.purchasePrice ?? null;
  }

  cancel(shopId: number, invoiceId: number): Promise<any> {
    return this.uzum.post(`/seller/shop/${shopId}/invoice/cancelInvoice`, { id: invoiceId });
  }

  setEttn(shopId: number, invoiceId: number, ettn: string): Promise<any> {
    return this.uzum.post(`/seller/shop/${shopId}/v2/invoice/update`, {
      invoiceId,
      externalNumber: ettn,
    });
  }

  async slots(shopId: number, invoice: any): Promise<TimeSlot[]> {
    const res = await this.uzum.post(`/seller/shop/${shopId}/v2/invoice/time-slot/get`, {
      invoiceIds: [invoice.id],
      poolSource: invoice.stock.poolSource,
      timeFrom: Date.now() + 60 * 60 * 1000,
    });
    return pickSlots(res?.payload?.timeSlots ?? [], {
      minLeadHours: envNumber('AUTO_BOOK_MIN_LEAD_HOURS', 2),
      maxDays: envNumber('AUTO_BOOK_MAX_DAYS', 30),
    });
  }

  setSlot(shopId: number, invoice: any, timeFrom: number): Promise<any> {
    return this.uzum.post(`/seller/shop/${shopId}/v2/invoice/time-slot/set`, {
      timeFrom,
      invoiceIds: [invoice.id],
      stockId: invoice.stock.id,
      poolSource: invoice.stock.poolSource,
    });
  }

  /** Eng yaqin bo'sh vaqtni bron qiladi. Slotni boshqa sotuvchi olib qo'ysa, keyingisini sinaydi. */
  async bookNearestSlot(shopId: number, invoice: any): Promise<TimeSlot | null> {
    const candidates = (await this.slots(shopId, invoice)).slice(0, 3);
    let lastError: unknown;
    for (const slot of candidates) {
      try {
        await this.setSlot(shopId, invoice, slot.timeFrom);
        return slot;
      } catch (err) {
        if (!(err instanceof UzumApiError) || err.status === 401) throw err;
        lastError = err;
        this.logger.warn(`#${invoice.id}: ${new Date(slot.timeFrom).toISOString()} band - ${err.message}`);
      }
    }
    if (lastError) throw lastError;
    return null;
  }

  /** Slotsiz yangi nakladnoylarning har biriga eng yaqin vaqtni bron qiladi. */
  async autoBook(shopId: number): Promise<{ invoice: any; slot: TimeSlot }[]> {
    const maxAgeDays = envNumber('AUTO_BOOK_MAX_INVOICE_AGE_DAYS', 7);
    const pending = (await this.list(shopId, 0, 20)).filter((i) => needsAutoSlot(i, maxAgeDays));

    const booked = [];
    for (const invoice of pending) {
      try {
        const slot = await this.bookNearestSlot(shopId, invoice);
        if (slot) booked.push({ invoice, slot });
      } catch (err: any) {
        if (err instanceof UzumApiError && err.code === BLOCKED_CODE) break; // UzumClient o'zi logga yozadi
        this.logger.error(`#${invoice.id} uchun avtomatik bron xatosi: ${err.message}`);
      }
    }
    return booked;
  }

  /** Nakladnoy PDF va QR yorliqlar doim birga qaytadi. */
  async documents(
    shopId: number,
    shopTitle: string,
    invoiceId: number,
    options: { stickersPerItem?: number; labelTypeId?: number } = {},
  ): Promise<InvoiceDocuments> {
    const stickersPerItem = options.stickersPerItem ?? this.stickersPerItem(shopTitle);
    const skus = (await this.products(shopId, invoiceId)).flatMap((p) => p.skuForInvoiceDtoList);
    const data = skus.map((sku) => ({
      barcodeTypeId: options.labelTypeId ?? envNumber('QR_LABEL_TYPE_ID', 5),
      skuId: sku.id,
      amount: sku.quantityToStock * stickersPerItem,
    }));
    const qrPdf = await this.printQr(shopId, data);

    let invoicePdf: Buffer | null = null;
    let warning: string | undefined;
    try {
      const res = await this.uzum.get(`/seller/shop/${shopId}/invoice/printInvoice`, { invoiceId });
      invoicePdf = Buffer.from(res.pdf, 'base64');
    } catch (err) {
      const code = err instanceof UzumApiError ? err.code : undefined;
      if (code === '003-invoice-time-slot-required') {
        warning =
          "Uzum nakladnoy PDF'ini faqat ta'minlash vaqti tanlangandan keyin beradi. Hozircha faqat yorliqlar tayyor.";
      } else if (code === BLOCKED_CODE) {
        warning = "Nakladnoy PDF'ini bu server ololmaydi, uni kabinetdan yuklab oling. Yorliqlar tayyor.";
      } else {
        throw err;
      }
    }

    return {
      invoiceId,
      invoicePdf,
      qrPdf,
      stickersPerItem,
      stickersTotal: data.reduce((sum, d) => sum + d.amount, 0),
      warning,
    };
  }

  printQr(
    shopId: number,
    data: { barcodeTypeId: number; skuId: number; amount: number }[],
  ): Promise<Buffer> {
    if (this.openApi.enabled) return this.openApi.printLabels(shopId, data);
    return this.uzum.request('POST', `/seller/shop/${shopId}/products/v3/barcodes/print`, {
      body: { data },
      binary: true,
    });
  }
}
