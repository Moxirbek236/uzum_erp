import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { UpdateShopNamesSeed } from './seeds/update-shop-names.seed';

@Injectable()
export class SeederService implements OnModuleInit {
  private readonly logger = new Logger(SeederService.name);

  constructor(
    private readonly updateShopNamesSeed: UpdateShopNamesSeed
  ) {}

  async onModuleInit() {
    this.logger.log('Starting seeders...');
    try {
      await this.updateShopNamesSeed.run();
      this.logger.log('Seeders completed successfully.');
    } catch (error) {
      this.logger.error('Failed to run seeders', error);
    }
  }
}
