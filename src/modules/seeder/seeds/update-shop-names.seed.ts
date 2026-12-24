import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { uzumFetch } from '../../uzum-api/uzum-transport';

@Injectable()
export class UpdateShopNamesSeed {
  private readonly logger = new Logger(UpdateShopNamesSeed.name);

  constructor(private readonly prisma: PrismaService) {}

  async run() {
    this.logger.log('Running UpdateShopNamesSeed...');
    
    const firstUser = await this.prisma.user.findFirst({
      where: { uzumToken: { not: null } },
    });

    if (!firstUser || !firstUser.uzumToken) {
      this.logger.warn('No user with uzumToken found. Skipping shop names seeder.');
      return;
    }

    const token = firstUser.uzumToken;
    const headers: Record<string, string> = { 'Accept': 'application/json' };
    
    if (token.includes('=')) {
      headers['Cookie'] = token;
    } else {
      headers['Authorization'] = `Bearer ${token}`;
    }

    try {
      const res = await uzumFetch('https://api-seller.uzum.uz/api/seller/shop/', { headers });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          for (const apiShop of data) {
            if (apiShop.id && apiShop.shopTitle) {
              const updated = await this.prisma.shop.updateMany({
                where: { uzumShopId: apiShop.id, name: { not: apiShop.shopTitle } },
                data: { name: apiShop.shopTitle }
              });
              if (updated.count > 0) {
                this.logger.log(`Updated shop ID ${apiShop.id} to new name: ${apiShop.shopTitle}`);
              }
            }
          }
        }
      } else {
        this.logger.warn(`Failed to fetch shops from Uzum API: ${res.status}`);
      }
    } catch (e) {
      this.logger.error('Error fetching shops from Uzum API in seeder', e);
    }
  }
}
