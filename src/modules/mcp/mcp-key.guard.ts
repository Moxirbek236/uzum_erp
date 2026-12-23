import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Kalit "Authorization: Bearer <MCP_API_KEY>" orqali beriladi. Sarlavha qo'sha olmaydigan
 * mijozlar uchun MCP_ALLOW_URL_KEY=true bo'lsa /mcp/<kalit> manzili ham ishlaydi.
 */
@Injectable()
export class McpKeyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const expected = process.env.MCP_API_KEY;
    if (!expected) throw new ServiceUnavailableException('MCP_API_KEY sozlanmagan');

    const req = context.switchToHttp().getRequest<Request>();
    const header = req.headers.authorization?.replace(/^Bearer\s+/i, '');
    const fromUrl = process.env.MCP_ALLOW_URL_KEY === 'true' ? req.params.key : undefined;
    const given = header ?? fromUrl;

    if (typeof given !== 'string' || !timingSafeEqual(digest(given), digest(expected))) {
      throw new UnauthorizedException("MCP kaliti noto'g'ri");
    }
    return true;
  }
}
