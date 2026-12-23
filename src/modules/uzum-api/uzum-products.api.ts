import { Injectable } from '@nestjs/common';
import { UzumClient } from './uzum-client.service';
import { UzumOpenApi } from './uzum-open-api.service';
import {
  Characteristic,
  Combo,
  combinations,
  comboForSku,
  fillSkuTitle,
  LocalizedText,
  sameText,
} from './sku-combos';

export type ProductFilter = 'ALL' | 'ARCHIVE' | 'INACTIVE' | 'WARN' | 'WITHOUT_REQUIRED_FILTERS';

export interface Dimensions {
  width: number;
  height: number;
  length: number;
  weight: number;
}

export interface AttributeInput {
  code: string;
  value: string | number | boolean | string[];
}

export interface ProductTextInput {
  title?: Partial<LocalizedText>;
  shortDescription?: Partial<LocalizedText>;
  description?: Partial<LocalizedText>;
}

export interface CreateProductInput {
  title: LocalizedText;
  shortDescription: LocalizedText;
  description: LocalizedText;
  categoryId: number;
  sku: string;
  images: string[];
  characteristics: { characteristicId: number; values: string[] }[];
  colorImages?: { color: string; image: string }[];
  price: number;
  fullPrice?: number;
  ikpu: string;
  dimensions: Dimensions;
  warrantyMonths?: number;
  attributes?: AttributeInput[];
  skuOverrides?: { match: string[]; price?: number; fullPrice?: number; dimensions?: Dimensions }[];
}

export interface SkuEditInput {
  skuId: number;
  price?: number;
  fullPrice?: number;
  ikpu?: string;
  sellerItemCode?: string;
  dimensions?: Dimensions;
}

/** Uzum rasm ID'si, masalan "dbnhmdbgc6hc739bk5ag". */
const IMAGE_KEY = /^[a-z0-9]{20}$/;
const COLOR_CHARACTERISTIC_ID = -1;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

@Injectable()
export class UzumProductsApi {
  constructor(
    private readonly uzum: UzumClient,
    private readonly openApi: UzumOpenApi,
  ) {}

  async list(
    shopId: number,
    options: { filter?: ProductFilter; search?: string; page?: number; size?: number } = {},
  ): Promise<{ total: number; products: any[] }> {
    if (this.openApi.enabled) {
      const res = await this.openApi.products(shopId, {
        page: options.page ?? 0,
        size: options.size ?? 20,
        filter: options.filter === 'WARN' ? 'WARNING' : (options.filter ?? 'ALL'),
        searchQuery: options.search || undefined,
      });
      return { total: res.totalProductsAmount, products: res.productList ?? [] };
    }
    const res = await this.uzum.get(`/seller/shop/${shopId}/product/getProducts`, {
      page: options.page ?? 0,
      size: options.size ?? 20,
      filter: options.filter ?? 'ALL',
      sortBy: 'id',
      searchQuery: options.search ?? '',
      order: 'descending',
    });
    return { total: res.totalProductsAmount, products: res.productList ?? [] };
  }

  get(shopId: number, productId: number): Promise<any> {
    return this.uzum.get(`/seller/shop/${shopId}/product`, { productId });
  }

  /** SKU narxlari, o'lchamlari va shtrix-kodlari. */
  skuData(shopId: number, productId: number): Promise<any> {
    return this.uzum.get(`/seller/shop/${shopId}/product/${productId}/description-response`);
  }

  // ---------------------------------------------------------------- yaratish

  searchCategories(search: string): Promise<any> {
    return this.uzum.request('GET', '/categories', {
      api: 'assortment',
      query: { search, status: 'ACTIVE', page: 0, size: 20 },
    });
  }

  characteristics(shopId: number, categoryId: number): Promise<Characteristic[]> {
    return this.uzum.get(`/seller/shop/${shopId}/product/getDefinedCharacteristics`, {
      categoryIds: categoryId,
    });
  }

  async attributes(categoryId: number): Promise<any[]> {
    const model = await this.uzum.request('GET', `/categories/${categoryId}/infomodel`, {
      api: 'assortment',
    });
    return model.attributes ?? [];
  }

  async attributeOptions(code: string, search?: string): Promise<any[]> {
    const res = await this.uzum.request('GET', '/attributes/enums', {
      api: 'assortment',
      query: { attrCode: code, search, page: 0, size: 100 },
    });
    return res.attributeEnums ?? [];
  }

  async searchIkpu(search: string): Promise<any[]> {
    const res = await this.uzum.get('/seller/product/ikpu/search', { search, page: 0, size: 20 });
    return res.payload ?? [];
  }

  async create(shopId: number, input: CreateProductInput) {
    const available = await this.characteristics(shopId, input.categoryId);
    const chosen = input.characteristics.map(({ characteristicId, values }) => {
      const characteristic = available.find((c) => c.characteristicId === characteristicId);
      if (!characteristic) {
        throw new Error(`Bu toifada ${characteristicId} raqamli xususiyat yo'q.`);
      }
      return {
        ...characteristic,
        characteristicValues: values.map((wanted) => {
          const value = characteristic.characteristicValues.find((v) => sameText(v.title, wanted));
          if (!value) {
            throw new Error(`"${characteristic.characteristicTitle.uz}" ichida "${wanted}" qiymati yo'q.`);
          }
          return value;
        }),
      };
    });

    const imageKeys: string[] = [];
    for (const image of input.images) imageKeys.push(await this.imageKey(image));

    const colors = chosen.find((c) => c.characteristicId === COLOR_CHARACTERISTIC_ID);
    const colorImages = [];
    for (const color of colors?.characteristicValues ?? []) {
      const custom = input.colorImages?.find((c) => sameText(color.title, c.color));
      colorImages.push({
        color: color.title,
        colorImage: custom ? await this.imageKey(custom.image) : imageKeys[0],
        ordering: 0,
        status: 'ACTIVE',
      });
    }

    const filters = await this.uzum.get(`/seller/shop/${shopId}/filters/product`, {
      categoryId: input.categoryId,
    });

    const created = await this.uzum.post(
      `/seller/shop/${shopId}/product/createProduct`,
      {
        title: input.title,
        shortDescription: input.shortDescription,
        description: input.description,
        categoryId: input.categoryId,
        skuTitle: input.sku,
        vat: 'VAT0',
        productFields: input.warrantyMonths ? { WARRANTY: input.warrantyMonths } : {},
        productImages: imageKeys.map((key) => ({ key, status: 'ACTIVE' })),
        colorImages,
        colorVideos: [],
        colorCollectionImages: [],
        definedCharacteristics: chosen.map((c) => ({ ...c, defined: true })),
        customCharacteristics: [],
        filterValues: (filters as any[])
          .filter((f) => f.emptyValue)
          .map((f) => ({ filterId: f.id, filterValueId: f.emptyValue.id })),
        photoOnPreview: true,
        applyWatermark: false,
        productCertificates: [],
        tags: { ru: [] },
        synonyms: [],
        comments: [],
        video: null,
      },
      { testVariant: 'B' },
    );

    // Shu joydan keyin mahsulot Uzumda bor: xato bo'lsa ID yo'qolmasligi kerak
    try {
      return await this.completeNewProduct(shopId, created.id, input, chosen);
    } catch (err: any) {
      throw new Error(
        `Mahsulot kartochkasi yaratildi (ID ${created.id}), lekin SKU/atributlarni to'ldirishda xato: ${err.message}. Qayta yaratmang, shu ID ni tahrirlang.`,
      );
    }
  }

  private async completeNewProduct(
    shopId: number,
    productId: number,
    input: CreateProductInput,
    chosen: Characteristic[],
  ) {
    const combos = combinations(chosen);
    const draft = await this.skuData(shopId, productId);
    const prefix = `${draft.shopSkuTitle}-${input.sku}`;
    const bySkuTitle = new Map<string, Combo>();

    const skuList = draft.skuList.map((sku: any) => {
      const skuTitle = fillSkuTitle(sku.skuTitle, input.sku);
      const combo = comboForSku(skuTitle, prefix, combos);
      if (!combo) throw new Error(`${skuTitle} SKU xususiyatlari aniqlanmadi`);
      bySkuTitle.set(skuTitle, combo);

      const override = input.skuOverrides?.find((o) =>
        o.match.every((wanted) => combo.some((c) => sameText(c.value.title, wanted))),
      );
      const price = override?.price ?? input.price;
      return {
        fullPrice: override?.fullPrice ?? input.fullPrice ?? price,
        sellPrice: price,
        ikpu: input.ikpu,
        skuTitle,
        dimensions: override?.dimensions ?? input.dimensions,
        skuCharacteristicList: combo.map((c) => ({
          characteristicTitle: c.characteristic.characteristicTitle,
          characteristicValue: c.value.title,
          definedType: true,
        })),
        status: null,
      };
    });
    await this.sendSkus(shopId, productId, input.sku, skuList);

    const saved = await this.skuData(shopId, productId);
    const common = await this.resolveAttributes(input.categoryId, input.attributes ?? []);
    const patches = [];
    for (const sku of saved.skuList) {
      const own = [];
      for (const { characteristic, value } of bySkuTitle.get(sku.skuTitle) ?? []) {
        own.push(await this.characteristicAttribute(characteristic, value.title));
      }
      patches.push({ id: sku.id, attributes: [...own, ...common] });
    }
    await this.patchAttributes(productId, patches);
    return this.readiness(shopId, productId);
  }

  private async characteristicAttribute(characteristic: Characteristic, title: LocalizedText) {
    const attributeCode = `defined_characteristic_${Math.abs(characteristic.characteristicId)}`;
    const options = await this.attributeOptions(attributeCode, title.ru);
    const option = options.find((o) => sameText(o.localizedValue, title.ru));
    if (!option) throw new Error(`${attributeCode}: "${title.ru}" qiymati topilmadi`);
    return { attributeCode, attributeValue: { valueType: 'localizableEnum', value: option.code } };
  }

  private async resolveAttributes(categoryId: number, inputs: AttributeInput[]) {
    if (!inputs.length) return [];
    const model = await this.attributes(categoryId);
    const resolved = [];
    for (const { code, value } of inputs) {
      const attribute = model.find((a) => a.attributeCode === code);
      if (!attribute) throw new Error(`Bu toifada "${code}" atributi yo'q`);

      const valueType: string = attribute.valueType;
      let result: unknown = value;
      if (/enum/i.test(valueType)) {
        const codes = [];
        for (const item of Array.isArray(value) ? value : [String(value)]) {
          const options = [
            ...(await this.attributeOptions(code, item)),
            ...(await this.attributeOptions(code)),
          ];
          const option = options.find(
            (o) => o.code === item || o.value === item || sameText(o.localizedValue, item),
          );
          if (!option) throw new Error(`"${code}" atributida "${item}" qiymati yo'q`);
          codes.push(option.code);
        }
        result = /array/i.test(valueType) ? codes : codes[0];
      }
      resolved.push({ attributeCode: code, attributeValue: { valueType, value: result } });
    }
    return resolved;
  }

  private patchAttributes(productId: number, skus: { id: number; attributes: any[] }[]) {
    return this.uzum.request('PATCH', `/products/${productId}`, {
      api: 'assortment',
      body: { skus },
    });
  }

  async setAttributes(shopId: number, productId: number, inputs: AttributeInput[], skuIds?: number[]) {
    const product = await this.uzum.request('GET', `/products/${productId}`, { api: 'assortment' });
    const attributes = await this.resolveAttributes(product.category.id, inputs);
    const skus = product.skus.filter((s: any) => !skuIds || skuIds.includes(s.id));
    await this.patchAttributes(
      productId,
      skus.map((s: any) => ({ id: s.id, attributes })),
    );
    return this.readiness(shopId, productId);
  }

  /** Mahsulot holati va to'ldirilmagan majburiy atributlar. */
  async readiness(shopId: number, productId: number) {
    const [card, product] = await Promise.all([
      this.get(shopId, productId),
      this.uzum.request('GET', `/products/${productId}`, { api: 'assortment' }),
    ]);
    const required = (product.infomodelInfo?.attributes ?? []).filter(
      (a: any) => a.attributeType === 'sku' && a.required,
    );
    return {
      productId,
      title: card.title,
      status: card.status,
      moderation: card.moderationStatus?.title,
      blockReasons: card.blockReasons ?? [],
      skus: product.skus.map((sku: any) => {
        const filled = new Set(sku.attributes.map((a: any) => a.attributeCode));
        return {
          skuId: sku.id,
          status: sku.status,
          missingRequiredAttributes: required
            .filter((a: any) => !filled.has(a.attributeCode))
            .map((a: any) => ({ code: a.attributeCode, name: a.attributeName?.uz })),
        };
      }),
    };
  }

  // --------------------------------------------------------------- tahrirlash

  /** Kartochkani tahrirlaydi. Uzum saqlangan kartochkani o'zi qayta moderatsiyaga yuboradi. */
  async edit(shopId: number, productId: number, changes: ProductTextInput & { images?: string[] }) {
    const { productType, sourceContent, status, ...card } = await this.get(shopId, productId);
    const body = {
      ...card,
      id: productId,
      categoryId: card.category.id,
      photoOnPreview: true,
      filterValues: card.filters.flatMap((f: any) =>
        (f.values ?? []).map((v: any) => ({ filterId: f.id, filterValueId: v.id })),
      ),
      definedCharacteristics: card.definedCharacteristics.map((c: any) => ({ ...c, defined: true })),
      title: { ...card.title, ...changes.title },
      shortDescription: { ...card.shortDescription, ...changes.shortDescription },
      description: { ...card.description, ...changes.description },
    };
    if (changes.images?.length) {
      const existing = new Map<string, any>(card.productImages.map((i: any) => [i.key, i]));
      body.productImages = [];
      for (const image of changes.images) {
        const key = await this.imageKey(image);
        body.productImages.push(existing.get(key) ?? { key, status: 'ACTIVE' });
      }
    }
    await this.uzum.post(`/seller/shop/${shopId}/product/editProduct`, body);
    return this.readiness(shopId, productId);
  }

  async editSkus(shopId: number, productId: number, edits: SkuEditInput[]) {
    const data = await this.skuData(shopId, productId);
    const known = new Set(data.skuList.map((s: any) => s.id));
    const unknown = edits.filter((e) => !known.has(e.skuId)).map((e) => e.skuId);
    if (unknown.length) throw new Error(`Bu mahsulotda bunday SKU yo'q: ${unknown.join(', ')}`);

    // Uzum bu so'rovda mahsulotning barcha SKUlarini kutadi
    const skuList = data.skuList.map((sku: any) => {
      const edit = edits.find((e) => e.skuId === sku.id);
      return {
        id: sku.id,
        fullPrice: edit?.fullPrice ?? sku.fullPrice,
        sellPrice: edit?.price ?? sku.sellPrice,
        ikpu: edit?.ikpu ?? sku.ikpu,
        skuTitle: sku.skuTitle,
        sellerItemCode: edit?.sellerItemCode ?? sku.sellerItemCode ?? undefined,
        barcode: sku.barcode ?? undefined,
        // Omborda o'lchangan o'lchamlarni o'zgartirib bo'lmaydi
        dimensions: sku.updatedFromWms ? undefined : (edit?.dimensions ?? sku.dimensions),
        skuCharacteristicList: sku.skuCharacteristicList,
        status: null,
      };
    });
    await this.sendSkus(shopId, productId, data.productSkuTitle, skuList);
    return this.skuData(shopId, productId);
  }

  private sendSkus(shopId: number, productId: number, productSku: string, skuList: any[]) {
    return this.uzum.post(`/seller/shop/${shopId}/product/sendSkuData`, {
      productId,
      skuForProduct: productSku,
      skuList,
      skuTitlesForCustomCharacteristics: [],
    });
  }

  /** Faqat narxni o'zgartiradi. Aksiyadagi SKU narxini Uzum o'zgartirtirmaydi. */
  async updatePrices(
    shopId: number,
    productId: number,
    changes: { skuId: number; price: number; fullPrice?: number }[],
    maxChangePercent: number,
  ) {
    const official = this.openApi.enabled;
    const skuList = official
      ? (await this.openApi.product(shopId, productId)).skuList.map((s: any) => ({
          id: s.skuId,
          skuTitle: s.skuFullTitle ?? s.skuTitle,
          sellPrice: s.price,
        }))
      : (await this.skuData(shopId, productId)).skuList;
    const planned = changes.map((change) => {
      const sku = skuList.find((s: any) => s.id === change.skuId);
      if (!sku) throw new Error(`Bu mahsulotda ${change.skuId} SKU yo'q.`);
      if (official && !change.fullPrice) {
        throw new Error(`${sku.skuTitle}: fullPrice (chegirmasiz narx) ham kerak, rasmiy API uni ko'rsatmaydi.`);
      }
      const fullPrice = change.fullPrice ?? Math.max(sku.fullPrice ?? 0, change.price);
      if (change.price > fullPrice) {
        throw new Error(`${sku.skuTitle}: sotish narxi to'liq narxdan katta bo'lmasin.`);
      }
      const diff = sku.sellPrice ? (Math.abs(change.price - sku.sellPrice) / sku.sellPrice) * 100 : 0;
      if (diff > maxChangePercent) {
        throw new Error(
          `${sku.skuTitle}: ${sku.sellPrice} -> ${change.price} (${Math.round(diff)}%). Bu ${maxChangePercent}% chegaradan katta, hech bir narx o'zgartirilmadi. To'g'ri bo'lsa maxChangePercent ni oshiring.`,
        );
      }
      return { skuId: change.skuId, sku: sku.skuTitle, oldPrice: sku.sellPrice, price: change.price, fullPrice };
    });

    if (official) {
      await this.openApi.sendPrices(
        shopId,
        productId,
        planned.map((p) => ({ skuId: p.skuId, skuTitle: p.sku, fullPrice: p.fullPrice, sellPrice: p.price })),
      );
      return planned.map((p) => ({ ...p, ok: true }));
    }

    const results = [];
    for (const { skuId, sku, oldPrice, price, fullPrice } of planned) {
      try {
        await this.uzum.request('PUT', `/product/${productId}/sku/price`, {
          api: 'assortment',
          body: { skuId, fullPrice, price },
        });
        results.push({ skuId, sku, oldPrice, price, fullPrice, ok: true });
      } catch (err: any) {
        results.push({ skuId, sku, oldPrice, price, fullPrice, ok: false, error: err.message });
      }
    }
    return results;
  }

  // -------------------------------------------------------------------- arxiv

  archive(shopId: number, productId: number, skuId?: number) {
    return this.uzum.post(`/seller/shop/${shopId}/product/${skuId ? `sku/${skuId}` : productId}/archive`);
  }

  restore(shopId: number, productId: number, skuId?: number) {
    return this.uzum.post(
      `/seller/shop/${shopId}/product/${skuId ? `sku/${skuId}` : productId}/archive/restore`,
    );
  }

  // -------------------------------------------------------------------- rasm

  /** Uzum rasm ID'si yoki images.uzum.uz havolasini o'zicha oladi, boshqa https havolani yuklaydi. */
  private async imageKey(image: string): Promise<string> {
    if (IMAGE_KEY.test(image)) return image;
    const url = new URL(image);
    if (url.hostname === 'images.uzum.uz') return url.pathname.split('/')[1];
    return this.uploadImage(url);
  }

  private async uploadImage(url: URL): Promise<string> {
    const uploadKey = process.env.UZUM_IMAGES_UPLOAD_KEY;
    if (!uploadKey) {
      throw new Error("Yangi rasm yuklash uchun serverda UZUM_IMAGES_UPLOAD_KEY sozlanmagan. Hozircha images.uzum.uz havolasini bering.");
    }
    if (url.protocol !== 'https:' || !/\.[a-z]{2,}$/i.test(url.hostname)) {
      throw new Error("Rasm havolasi ochiq https:// manzil bo'lishi kerak.");
    }

    const source = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
    const type = source.headers.get('content-type') ?? '';
    if (!source.ok || !type.startsWith('image/')) throw new Error(`Rasmni olib bo'lmadi: ${url.href}`);
    const bytes = await source.arrayBuffer();
    if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error('Rasm 15 MB dan katta.');

    const form = new FormData();
    form.append('file', new Blob([bytes], { type }), url.pathname.split('/').pop() || 'image.jpg');
    form.append('tags', 'product');
    const res = await fetch('https://images-uploader.uzum.uz/upload', {
      method: 'POST',
      body: form,
      headers: { Authorization: uploadKey },
      signal: AbortSignal.timeout(60_000),
    });
    const data: any = await res.json().catch(() => null);
    if (!data?.payload?.key) throw new Error(`Uzum rasmni qabul qilmadi: ${data?.error || res.status}`);
    return data.payload.key;
  }
}
