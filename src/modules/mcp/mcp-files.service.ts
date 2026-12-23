import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

const TTL_MS = 60 * 60 * 1000;
const MAX_FILES = 200;

/** PDF'lar uchun 1 soat yashaydigan, taxmin qilib bo'lmaydigan yuklab olish havolalari. */
@Injectable()
export class McpFilesService {
  private readonly files = new Map<string, { name: string; data: Buffer; expiresAt: number }>();

  publish(name: string, data: Buffer): string {
    const now = Date.now();
    for (const [id, file] of this.files) {
      if (file.expiresAt < now || this.files.size >= MAX_FILES) this.files.delete(id);
    }
    const id = randomUUID();
    this.files.set(id, { name, data, expiresAt: now + TTL_MS });
    const base =
      process.env.PUBLIC_BASE_URL ||
      process.env.RENDER_EXTERNAL_URL ||
      `http://localhost:${process.env.PORT || 4000}`;
    return `${base}/mcp-files/${id}`;
  }

  find(id: string): { name: string; data: Buffer } | undefined {
    const file = this.files.get(id);
    return file && file.expiresAt >= Date.now() ? file : undefined;
  }
}
