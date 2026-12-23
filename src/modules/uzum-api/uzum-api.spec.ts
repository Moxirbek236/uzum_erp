import { needsAutoSlot, pickSlots } from './slot-picker';
import { combinations, comboForSku, fillSkuTitle } from './sku-combos';
import { salesFromOrders } from './sales-report';
import { longestActiveSale, salePrice } from './uzum-marketing.api';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 23, 13, 0);

describe('pickSlots', () => {
  const slot = (hours: number) => ({ timeFrom: NOW + hours * HOUR, timeTo: NOW + (hours + 1) * HOUR });
  const window = { minLeadHours: 2, maxDays: 30 };

  it('eng yaqin vaqtni birinchi qo\'yadi', () => {
    expect(pickSlots([slot(100), slot(5), slot(48)], window, NOW)[0]).toEqual(slot(5));
  });

  it("juda yaqin va Uzumning bir yil keyingi soxta slotini tashlab ketadi", () => {
    expect(pickSlots([slot(1), slot(24 * 313)], window, NOW)).toEqual([]);
  });
});

describe('needsAutoSlot', () => {
  const invoice = (over: object) => ({
    invoiceStatus: { value: 'CREATED' },
    timeSlotReservation: null,
    dateCreated: '23.12.2026',
    ...over,
  });

  it('faqat yangi, slotsiz, yaratilgan nakladnoyni oladi', () => {
    expect(needsAutoSlot(invoice({}), 7, NOW)).toBe(true);
    expect(needsAutoSlot(invoice({ dateCreated: '10.10.2026' }), 7, NOW)).toBe(false);
    expect(needsAutoSlot(invoice({ timeSlotReservation: { timeFrom: 1 } }), 7, NOW)).toBe(false);
    expect(needsAutoSlot(invoice({ invoiceStatus: { value: 'CANCELED' } }), 7, NOW)).toBe(false);
  });
});

describe('SKU kombinatsiyalari', () => {
  const value = (uz: string, skuValue: string) => ({ title: { uz, ru: uz }, value: uz, skuValue });
  const combos = combinations([
    {
      characteristicId: -7,
      characteristicTitle: { uz: "O'lcham", ru: 'Размер' },
      characteristicValues: [value('42', '42'), value('43', '43')],
    },
    {
      characteristicId: -1,
      characteristicTitle: { uz: 'Rang', ru: 'Цвет' },
      characteristicValues: [value('Qora', 'ЧЕРН'), value('Qora shisha', 'ЧЕРНСТЕ')],
    },
  ]);

  it('SKU nomidan qiymatlarni topadi, tartibidan qat\'i nazar', () => {
    const title = fillSkuTitle('FOOTZY-null-ЧЕРНСТЕ-43', 'CLOUD');
    expect(title).toBe('FOOTZY-CLOUD-ЧЕРНСТЕ-43');
    expect(comboForSku(title, 'FOOTZY-CLOUD', combos)?.map((c) => c.value.title.uz)).toEqual([
      '43',
      'Qora shisha',
    ]);
    expect(comboForSku('FOOTZY-CLOUD-ОҚ-43', 'FOOTZY-CLOUD', combos)).toBeUndefined();
  });
});

describe('aksiyalar', () => {
  it('eng uzun faol aksiyani tanlaydi', () => {
    const sale = (id: number, status: string, startDate: string, finishDate: string) => ({
      id, status, startDate, finishDate,
    });
    expect(
      longestActiveSale([
        sale(535, 'ACTIVE', '2026-12-22', '2027-01-05'),
        sale(529, 'ACTIVE', '2026-11-30', '2027-01-14'),
        sale(378, 'COMPLETED', '2026-01-01', '2026-12-31'),
      ]).id,
    ).toBe(529);
  });

  it('tavsiya narxidan oshmaydi va katta chegirmani o\'tkazib yuboradi', () => {
    const sku = { currentSellPrice: 30000, recommendedPrice: 29700 };
    expect(salePrice(sku, { maxDiscountPercent: 30 })).toEqual({ price: 29700 });
    expect(salePrice(sku, { maxDiscountPercent: 30, discountPercent: 10 })).toEqual({ price: 27000 });
    expect(salePrice({ ...sku, recommendedPrice: 15000 }, { maxDiscountPercent: 30 })).toHaveProperty('skip');
  });
});

describe('salesFromOrders', () => {
  const order = (over: object) => ({
    orderId: 1, productId: 7, productTitle: 'P', status: 'PROCESSING', amount: 2, amountReturns: 0,
    sellPrice: 100, sellerProfit: 150, date: Date.UTC(2026, 11, 22, 20, 0), ...over,
  });

  it('Toshkent kuni bo\'yicha guruhlaydi, bekor va qaytganlarni chiqarib tashlaydi', () => {
    const rows = salesFromOrders(
      [
        order({}),
        order({ orderId: 2, amount: 2, amountReturns: 1, sellerProfit: 70 }),
        order({ orderId: 3, status: 'CANCELED' }),
      ],
      'day',
    );
    expect(rows).toEqual([
      { date: '2026-12-23', revenue: 300, itemsSold: 3, afterCommission: 220, orders: 2 },
    ]);
  });

  it('hafta dushanbadan boshlanadi', () => {
    expect(salesFromOrders([order({})], 'week')[0].date).toBe('2026-12-21');
  });
});
