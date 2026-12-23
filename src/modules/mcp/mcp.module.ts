import { Module } from '@nestjs/common';
import { UzumApiModule } from '../uzum-api/uzum-api.module';
import { McpFilesService } from './mcp-files.service';
import { McpController } from './mcp.controller';
import { McpToolsService } from './mcp-tools.service';

@Module({
  imports: [UzumApiModule],
  controllers: [McpController],
  providers: [McpToolsService, McpFilesService],
})
export class McpModule {}
