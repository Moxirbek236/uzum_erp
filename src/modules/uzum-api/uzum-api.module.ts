import { Module } from '@nestjs/common';
import { UzumIntegrationModule } from '../uzum-integration/uzum-integration.module';
import { UzumClient } from './uzum-client.service';
import { UzumInsightsApi } from './uzum-insights.api';
import { UzumInvoicesApi } from './uzum-invoices.api';
import { UzumMarketingApi } from './uzum-marketing.api';
import { UzumOpenApi } from './uzum-open-api.service';
import { UzumProductsApi } from './uzum-products.api';

const apis = [UzumClient, UzumOpenApi, UzumInvoicesApi, UzumProductsApi, UzumMarketingApi, UzumInsightsApi];

@Module({
  imports: [UzumIntegrationModule],
  providers: apis,
  exports: apis,
})
export class UzumApiModule {}
