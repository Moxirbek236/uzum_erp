import {
  Controller,
  Get,
  Header,
  MethodNotAllowedException,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { McpFilesService } from './mcp-files.service';
import { McpKeyGuard } from './mcp-key.guard';
import { McpToolsService } from './mcp-tools.service';

@Controller()
export class McpController {
  constructor(
    private readonly tools: McpToolsService,
    private readonly files: McpFilesService,
  ) {}

  @Post(['mcp', 'mcp/:key'])
  @UseGuards(McpKeyGuard)
  async handle(@Req() req: Request, @Res() res: Response) {
    // Sessiyasiz: har bir so'rov mustaqil, server qayta ishga tushsa ham mijoz uzilmaydi
    const server = this.tools.createServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }

  @Get(['mcp', 'mcp/:key'])
  @UseGuards(McpKeyGuard)
  stream() {
    throw new MethodNotAllowedException();
  }

  @Get('mcp-files/:id')
  @Header('Cache-Control', 'private, no-store')
  file(@Param('id') id: string) {
    const file = this.files.find(id);
    if (!file) throw new NotFoundException("Fayl topilmadi yoki havola muddati o'tgan");
    return new StreamableFile(file.data, {
      type: 'application/pdf',
      disposition: `inline; filename="${file.name}"`,
    });
  }
}
