import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../core/prisma/prisma.service';
import { UzumOpenApi } from '../uzum-api/uzum-open-api.service';
import { uzumFetch } from '../uzum-api/uzum-transport';

const SYNC_DAYS = 90;

@Injectable()
export class FinanceService {
  private readonly logger = new Logger(FinanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly openApi: UzumOpenApi,
  ) {}

  async getFinanceSummary(shopId?: number, page = 0, size = 20) {
    const summaryWhere = shopId ? { shopId } : {};
    const ordersWhere = shopId ? { shopId } : {};

    const [summaries, totalOrders, orders] = await Promise.all([
      this.prisma.financeSummary.findMany({ where: summaryWhere }),
      this.prisma.order.count({ where: ordersWhere }),
      this.prisma.order.findMany({
        where: ordersWhere,
        orderBy: { createdAt: 'desc' },
        skip: page * size,
        take: size,
      }),
    ]);

    // Aggregate summaries if multiple shops
    let aggregatedSummary = {
      commonBalance: 0,
      returnsPerMonth: 0,
      regularWithdrawSum: 0,
      urgentWithdrawSum: 0,
      expenses: [] as any[],
    };

    for (const s of summaries) {
      aggregatedSummary.commonBalance += s.commonBalance || 0;
      aggregatedSummary.returnsPerMonth += s.returnsPerMonth || 0;
      aggregatedSummary.regularWithdrawSum += s.regularWithdrawSum || 0;
      aggregatedSummary.urgentWithdrawSum += s.urgentWithdrawSum || 0;
      
      if (s.expenses && Array.isArray(s.expenses)) {
        aggregatedSummary.expenses = [...aggregatedSummary.expenses, ...s.expenses];
      }
    }

    // Merge same expenses sources
    const mergedExpenses = aggregatedSummary.expenses.reduce((acc: any, curr: any) => {
      const existing = acc.find((e: any) => e.source === curr.source);
      if (existing) {
        existing.expended += curr.expended;
      } else {
        acc.push({ ...curr });
      }
      return acc;
    }, []);

    aggregatedSummary.expenses = mergedExpenses;

    return {
      summary: aggregatedSummary,
      orders: {
        total: totalOrders,
        page,
        size,
        items: orders,
      },
    };
  }

  async syncFinanceDataFromUzum(token: string) {
    try {
      this.logger.log('Starting sync of Uzum finance data...');
      const shops = await this.prisma.shop.findMany();
      if (shops.length === 0) {
        this.logger.warn('No shops found in DB to sync finance for.');
        return;
      }

      const baseUrl = process.env.UZUM_SELLER_API_BASE || 'https://api-seller.uzum.uz';
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      };

      if (token.includes('=')) {
        headers['Cookie'] = token;
      } else {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const shopIds = shops.map((s) => s.uzumShopId).join(',');

      // 1. Sync Finance Info
      try {
        const infoUrl = `${baseUrl}/api/seller/finance/info?shopIds=${shopIds}`;
        const res = await uzumFetch(infoUrl, { headers });
        if (res.ok) {
          const data = await res.json();
          const payload = data.payload || {};

          const regularSum = payload.regularWithdrawInfo?.sum || 0;
          const regularDate = payload.regularWithdrawInfo?.withdrawalDate || null;
          const urgentAllowed = payload.urgentWithdrawInfo?.allowed || false;
          const urgentSum = payload.urgentWithdrawInfo?.forWithdrawalSum || 0;
          
          const balanceSum = payload.balanceStatisticInfo?.commonBalanceSum || 0;
          const returnsSum = payload.balanceStatisticInfo?.returnsPerMonthSum || 0;
          const expenses = payload.balanceStatisticInfo?.expensesStatementDetail?.expenses || [];

          // Since the API returns aggregated info if we pass multiple shopIds, 
          // we might just store it under the first shop or evenly. 
          // But ideally, we should fetch per shop to have granular data.
          // Let's refetch per shop to store accurately!
          
          for (const shop of shops) {
            const shopRes = await uzumFetch(`${baseUrl}/api/seller/finance/info?shopIds=${shop.uzumShopId}`, { headers });
            if (shopRes.ok) {
              const sData = await shopRes.json();
              const sPayload = sData.payload || {};

              // Fetch Sales Chart Data from Analytics CubeJS API
              let salesChartData = null;
              try {
                const queryObj = {
                  timezone: 'Asia/Tashkent',
                  measures: ['Sales.gmv_purchased_after_returns_measure'],
                  dimensions: ['Sales.shop_id'],
                  timeDimensions: [
                    {
                      dimension: 'Sales.created_at',
                      dateRange: 'from 30 days ago to now',
                      granularity: 'day'
                    }
                  ],
                  filters: [
                    {
                      member: 'Sales.shop_id',
                      operator: 'equals',
                      values: [String(shop.uzumShopId)]
                    }
                  ]
                };
                const encodedQuery = encodeURIComponent(JSON.stringify(queryObj));
                const cubeUrl = `https://analytics-seller.uzum.uz/cubejs-api/v1/load?query=${encodedQuery}&queryType=multi`;
                const cubeRes = await uzumFetch(cubeUrl, { headers });
                if (cubeRes.ok) {
                  const cubeData = await cubeRes.json();
                  if (cubeData.results && cubeData.results.length > 0) {
                    salesChartData = cubeData.results[0].data;
                  }
                }
              } catch (e) {
                this.logger.error(`Failed to fetch analytics for shop ${shop.uzumShopId}`, e);
              }

              await this.prisma.financeSummary.upsert({
                where: { shopId: shop.uzumShopId },
                update: {
                  commonBalance: sPayload.balanceStatisticInfo?.commonBalanceSum || 0,
                  returnsPerMonth: sPayload.balanceStatisticInfo?.returnsPerMonthSum || 0,
                  regularWithdrawSum: sPayload.regularWithdrawInfo?.sum || 0,
                  regularWithdrawalDate: sPayload.regularWithdrawInfo?.withdrawalDate || null,
                  urgentWithdrawAllowed: sPayload.urgentWithdrawInfo?.allowed || false,
                  urgentWithdrawSum: sPayload.urgentWithdrawInfo?.forWithdrawalSum || 0,
                  expenses: sPayload.balanceStatisticInfo?.expensesStatementDetail?.expenses || [],
                  salesChartData: salesChartData || undefined,
                },
                create: {
                  shopId: shop.uzumShopId,
                  commonBalance: sPayload.balanceStatisticInfo?.commonBalanceSum || 0,
                  returnsPerMonth: sPayload.balanceStatisticInfo?.returnsPerMonthSum || 0,
                  regularWithdrawSum: sPayload.regularWithdrawInfo?.sum || 0,
                  regularWithdrawalDate: sPayload.regularWithdrawInfo?.withdrawalDate || null,
                  urgentWithdrawAllowed: sPayload.urgentWithdrawInfo?.allowed || false,
                  urgentWithdrawSum: sPayload.urgentWithdrawInfo?.forWithdrawalSum || 0,
                  expenses: sPayload.balanceStatisticInfo?.expensesStatementDetail?.expenses || [],
                  salesChartData: salesChartData || undefined,
                }
              });
            }
          }
        }
      } catch (e) {
        this.logger.error('Failed to sync finance info:', e);
      }

      // 2. Sync Finance Orders
      for (const shop of shops) {
        try {
          // Kabinetning finance/orders manzili o'chirilgan, buyurtmalar rasmiy API'dan olinadi
          if (!this.openApi.enabled) {
            this.logger.warn("Buyurtmalar sinxronlanmadi: Uzum OpenAPI kaliti yo'q");
            break;
          }
          const now = Date.now();
          const orderItems = await this.openApi.allOrders(shop.uzumShopId, now - SYNC_DAYS * 86_400_000, now);
            for (const item of orderItems) {
              const orderIdStr = String(item.id);
              await this.prisma.order.upsert({
                where: { id: orderIdStr },
                update: {
                  status: item.status || 'COMPLETED',
                  sellPrice: item.sellPrice ?? item.sellerPrice ?? 0,
                  sellerProfit: item.sellerProfit || 0,
                  commission: item.commission || 0,
                  purchasePrice: item.purchasePrice || 0,
                  logisticDeliveryFee: item.logisticDeliveryFee || 0,
                  amountReturns: item.amountReturns || 0,
                  productTitle: item.productTitle || 'Unknown',
                  orderedAt: item.date ? new Date(item.date) : null,
                  uzumOrderId: item.orderId ? String(item.orderId) : null,
                  skuTitle: item.skuTitle || null,
                  productId: item.productId || null,
                  photoKey: item.productImage?.photoKey || null,
                  amount: item.amount || 1,
                },
                create: {
                  id: orderIdStr,
                  shopId: shop.uzumShopId,
                  status: item.status || 'COMPLETED',
                  sellPrice: item.sellPrice ?? item.sellerPrice ?? 0,
                  sellerProfit: item.sellerProfit || 0,
                  commission: item.commission || 0,
                  purchasePrice: item.purchasePrice || 0,
                  logisticDeliveryFee: item.logisticDeliveryFee || 0,
                  amountReturns: item.amountReturns || 0,
                  productTitle: item.productTitle || 'Unknown',
                  orderedAt: item.date ? new Date(item.date) : null,
                  uzumOrderId: item.orderId ? String(item.orderId) : null,
                  skuTitle: item.skuTitle || null,
                  productId: item.productId || null,
                  photoKey: item.productImage?.photoKey || null,
                  amount: item.amount || 1,
                }
              });
            }
          this.logger.log(`Synced ${orderItems.length} finance orders for shop ${shop.uzumShopId}`);
        } catch (e) {
          this.logger.error(`Failed to sync finance orders for shop ${shop.uzumShopId}:`, e);
        }
      }

      this.logger.log(`Successfully synced finance data from Uzum API`);
    } catch (err) {
      this.logger.error('Error in syncFinanceDataFromUzum:', err);
    }
  }
}
