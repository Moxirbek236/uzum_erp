import { Module } from '@nestjs/common';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { ReviewsModule } from '../reviews/reviews.module';
import { ProductsModule } from '../products/products.module';
import { FinanceModule } from '../finance/finance.module';
import { UzumIntegrationModule } from '../uzum-integration/uzum-integration.module';
import { FboInvoicesModule } from '../fbo-invoices/fbo-invoices.module';

@Module({
  imports: [ReviewsModule, ProductsModule, FinanceModule, UzumIntegrationModule, FboInvoicesModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsService],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}
