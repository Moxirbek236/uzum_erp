import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

/** Render bepul tarifda 15 daqiqa kiruvchi so'rov bo'lmasa serverni uxlatadi. KEEP_ALIVE=false o'chiradi. */
@Injectable()
export class KeepAliveService {
  private readonly logger = new Logger(KeepAliveService.name);

  @Cron('0 */10 * * * *')
  async ping() {
    const url = process.env.RENDER_EXTERNAL_URL;
    if (!url || process.env.KEEP_ALIVE === 'false') return;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      this.logger.log(`Keep-alive: HTTP ${res.status}`);
    } catch (err: any) {
      this.logger.warn(`Keep-alive: ${err.message}`);
    }
  }
}
