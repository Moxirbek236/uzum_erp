import { Module } from '@nestjs/common';
import { SeederService } from './seeder.service';
import { UpdateShopNamesSeed } from './seeds/update-shop-names.seed';
import { PrismaModule } from '../../core/prisma/prisma.module';

@Module({
  imports: [PrismaModule],
  providers: [SeederService, UpdateShopNamesSeed],
})
export class SeederModule {}
