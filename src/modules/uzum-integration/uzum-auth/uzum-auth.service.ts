import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { createUzumHeaders } from '../../uzum-api/uzum-request-headers';
import { uzumFetch } from '../../uzum-api/uzum-transport';

@Injectable()
export class UzumAuthService {
  private readonly logger = new Logger(UzumAuthService.name);
  private readonly baseUrl = process.env.UZUM_SELLER_API_BASE || 'https://api-seller.uzum.uz';
  private readonly financeUrl = process.env.UZUM_FINANCE_API_BASE || 'https://api.uzum.uz';

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Mock implementation for login to Uzum API, since actual Uzum Auth API might
   * require OTP or have specific internal flows.
   */
  async loginToUzum(identifier: string, password: string): Promise<{ token: string; name: string } | null> {
    try {
      this.logger.log(`Attempting real Uzum login for ${identifier}`);

      const payload = new URLSearchParams({
        grant_type: 'password',
        username: identifier,
        password: password,
        client_id: 'b2b-front',
      });

      const response = await uzumFetch(`${this.baseUrl}/api/oauth/token`, {
        method: 'POST',
        headers: {
          ...createUzumHeaders({
            accept: 'application/json',
            contentType: 'application/x-www-form-urlencoded',
          }),
          Authorization: 'Basic YjJiLWZyb250OmNsaWVudFNlY3JldA==',
        },
        body: payload.toString(),
      });

      if (!response.ok) {
        this.logger.warn(`Uzum API login failed with status: ${response.status}`);
        return null;
      }

      let tokenStr = '';
      let isCookie = false;

      try {
        const data = await response.json();
        if (data && data.access_token) tokenStr = data.access_token;
      } catch {
        // Ignore JSON parse error
      }

      if (!tokenStr) {
        const setCookie = response.headers.get('set-cookie');
        if (setCookie) {
          tokenStr = setCookie;
          isCookie = true;
        }
      }

      if (!tokenStr) {
        this.logger.warn('Uzum API login succeeded but no token/cookie found in response');
        return null;
      }

      const verifyRes = await uzumFetch(`${this.baseUrl}/api/seller/verification`, {
        method: 'GET',
        headers: createUzumHeaders({ token: tokenStr }),
      });

      if (verifyRes.ok) {
        this.logger.log(`Uzum Verification successful (200 OK) with ${isCookie ? 'Cookie' : 'Bearer'}`);
        return { token: tokenStr, name: identifier };
      }

      const errorText = await verifyRes.text();
      this.logger.warn(`Uzum Verification failed (Not 200). Status: ${verifyRes.status}, Body: ${errorText}`);
      return null;
    } catch (error) {
      this.logger.error('Error logging into Uzum API', error);
      return null;
    }
  }

  /**
   * Syncs the user's shops from Uzum API to our local DB
   * Endpoint: GET https://api.uzum.uz/api/seller/shop/
   */
  async syncShopsForUser(userId: string, token: string) {
    try {
      this.logger.log(`Fetching shops from Uzum API for user ${userId}`);

      // 1. Try GET https://api.uzum.uz/api/seller/shop/
      let shopsData: Array<{ id: number; shopTitle?: string; name?: string; title?: string }> = [];

      try {
        const res = await uzumFetch(`${this.financeUrl}/api/seller/shop/`, {
          headers: createUzumHeaders({ token }),
        });
        if (res.ok) {
          const parsed = await res.json();
          if (Array.isArray(parsed)) shopsData = parsed;
        }
      } catch (e) {
        this.logger.warn('Failed fetching /api/seller/shop/', e);
      }

      // 2. Try check_token if no shops found from previous endpoint
      if (shopsData.length === 0) {
        try {
          const checkRes = await uzumFetch(`${this.financeUrl}/api/auth/seller/check_token`, {
            method: 'POST',
            headers: createUzumHeaders({
              token,
              contentType: 'application/x-www-form-urlencoded',
            }),
            body: `token=${encodeURIComponent(token)}`,
          });

          if (checkRes.ok) {
            const checkData = await checkRes.json();
            const orgs = checkData?.organizations || {};
            for (const orgIdStr of Object.keys(orgs)) {
              const shopId = parseInt(orgIdStr, 10);
              if (!isNaN(shopId)) shopsData.push({ id: shopId, shopTitle: `Do'kon #${shopId}` });
            }
          }
        } catch (e) {
          this.logger.warn('Failed calling check_token for shops', e);
        }
      }

      if (shopsData.length > 0) {
        for (const shop of shopsData) {
          const shopName = shop.shopTitle || shop.name || shop.title || `Do'kon #${shop.id}`;
          await this.prisma.shop.upsert({
            where: { uzumShopId: shop.id },
            update: { name: shopName },
            create: { uzumShopId: shop.id, name: shopName },
          });

          await this.prisma.shopPermission.upsert({
            where: {
              shopId_userId_permission: {
                shopId: shop.id,
                userId: userId,
                permission: 'OWNER',
              },
            },
            update: {},
            create: {
              shopId: shop.id,
              userId: userId,
              permission: 'OWNER',
            },
          });
        }
        this.logger.log(`Synced ${shopsData.length} shops from Uzum API for user ${userId}`);
      } else {
        this.logger.log(`No shops returned from Uzum API for user ${userId}`);
      }
    } catch (error) {
      this.logger.error('Failed to sync shops', error);
    }
  }
}
