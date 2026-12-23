import { Module } from '@nestjs/common';
import { BotService } from './bot.service';
import { BotController } from './bot.controller';
import { UzumIntegrationModule } from '../uzum-integration/uzum-integration.module';
import { UzumApiModule } from '../uzum-api/uzum-api.module';

@Module({
  imports: [UzumIntegrationModule, UzumApiModule],
  providers: [BotService],
  controllers: [BotController]
})
export class BotModule {}
