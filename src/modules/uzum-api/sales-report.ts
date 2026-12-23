export type SalesGrouping = 'day' | 'week' | 'month' | 'product' | 'total';

const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;

function periodStart(time: number, grouping: SalesGrouping): string {
  const local = new Date(time + TASHKENT_OFFSET_MS);
  if (grouping === 'month') local.setUTCDate(1);
  if (grouping === 'week') local.setUTCDate(local.getUTCDate() - ((local.getUTCDay() + 6) % 7));
  return local.toISOString().slice(0, 10);
}

/** Rasmiy API buyurtmalaridan savdo hisoboti; qaytarilgan va bekor qilingan donalar kirmaydi. */
export function salesFromOrders(items: any[], grouping: SalesGrouping) {
  const rows = new Map<string | number, any>();
  for (const item of items) {
    if (item.status === 'CANCELED') continue;
    const sold = item.amount - (item.amountReturns ?? 0);
    if (sold <= 0) continue;

    const key =
      grouping === 'total' ? 'total' : grouping === 'product' ? item.productId : periodStart(item.date, grouping);
    let row = rows.get(key);
    if (!row) {
      row = {
        ...(grouping === 'product' ? { productId: key, title: item.productTitle } : {}),
        ...(grouping !== 'product' && grouping !== 'total' ? { date: key } : {}),
        revenue: 0,
        orderIds: new Set(),
        itemsSold: 0,
        afterCommission: 0,
      };
      rows.set(key, row);
    }
    row.revenue += (item.sellPrice ?? item.sellerPrice) * sold;
    row.orderIds.add(item.orderId);
    row.itemsSold += sold;
    row.afterCommission += item.sellerProfit ?? 0;
  }
  const result = [...rows.values()].map(({ orderIds, ...row }) => ({ ...row, orders: orderIds.size }));
  return grouping === 'product'
    ? result.sort((a, b) => b.revenue - a.revenue)
    : result.sort((a, b) => String(a.date).localeCompare(String(b.date)));
}
