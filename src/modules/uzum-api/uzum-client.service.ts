import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from '../../core/prisma/prisma.service';
import { UzumAuthService } from '../uzum-integration/uzum-auth/uzum-auth.service';

export class UzumApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'UzumApiError';
  }
}

type QueryValue = string | number | boolean | undefined | null;

export interface UzumRequestOptions {
  query?: Record<string, QueryValue | QueryValue[]>;
  body?: unknown;
  binary?: boolean;
  api?: 'seller' | 'assortment' | 'analytics';
}

/** Uzum seller kabineti API'lariga yagona kirish nuqtasi. */
@Injectable()
export class UzumClient implements OnApplicationBootstrap {
  private readonly logger = new Logger(UzumClient.name);
  private refreshing: Promise<string | null> | null = null;

  private readonly bases = {
    seller: `${process.env.UZUM_SELLER_API_BASE || 'https://api-seller.uzum.uz'}/api`,
    assortment: `${process.env.UZUM_PUBLIC_API_BASE || 'https://api.uzum.uz'}/api/assortment/v1`,
    analytics:
      process.env.UZUM_ANALYTICS_API_BASE ||
      'https://analytics-seller.uzum.uz/cubejs-api/v1',
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: UzumAuthService,
  ) {}

  /** Rasmiy seller OpenAPI shu serverdan ochiladimi: JSON javob (401 ham) - ha, HTML - tarmoq bloki. */
  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    const key = process.env.UZUM_OPENAPI_KEY;
    try {
      const res = await fetch('https://api-seller.uzum.uz/api/seller-openapi/v1/shops', {
        headers: { Accept: 'application/json', ...(key ? { Authorization: key } : {}) },
        signal: AbortSignal.timeout(20_000),
      });
      this.logger.log(
        `Uzum OpenAPI: HTTP ${res.status}, type=${res.headers.get('content-type')}, kalit=${key ? 'bor' : "yo'q"}`,
      );
    } catch (err: any) {
      this.logger.warn(`Uzum OpenAPI: ${err.message}`);
    }
  }

  get<T = any>(path: string, query?: UzumRequestOptions['query']): Promise<T> {
    return this.request<T>('GET', path, { query });
  }

  post<T = any>(path: string, body?: unknown, query?: UzumRequestOptions['query']): Promise<T> {
    return this.request<T>('POST', path, { body, query });
  }

  async request<T = any>(method: string, path: string, options: UzumRequestOptions = {}): Promise<T> {
    const token = (await this.storedToken()) ?? (await this.refreshToken());
    if (!token) {
      throw new UzumApiError(401, 'Uzum token topilmadi. Avval ERP orqali Uzum hisobiga kiring.');
    }

    let res = await this.send(method, path, options, token);
    if (res.status === 401) {
      const fresh = await this.refreshToken();
      if (fresh) res = await this.send(method, path, options, fresh);
    }

    if (!res.ok) throw await this.toError(res);
    if (options.binary) return Buffer.from(await res.arrayBuffer()) as T;

    const text = await res.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as T;
    }
  }

  private send(method: string, path: string, options: UzumRequestOptions, token: string) {
    const url = new URL(this.bases[options.api ?? 'seller'] + path);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item !== undefined && item !== null) url.searchParams.append(key, String(item));
      }
    }

    const headers: Record<string, string> = {
      Accept: options.binary ? '*/*' : 'application/json',
      'Accept-Language': 'uz-UZ',
    };
    if (token.includes('=')) headers.Cookie = token;
    else headers.Authorization = `Bearer ${token}`;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';

    return fetch(url, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(60_000),
    });
  }

  private async toError(res: Response): Promise<UzumApiError> {
    const text = await res.text().catch(() => '');
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      // JSON bo'lmagan javob API'dan emas, uning oldidagi himoyadan keladi
      const page = text.replace(/<(style|script)[\s\S]*?<\/\1>|<[^>]+>/gi, ' ').replace(/\s+/g, ' ').trim();
      this.logger.warn(
        `HTTP ${res.status}, server=${res.headers.get('server')}, type=${res.headers.get('content-type')}: ${page.slice(0, 300)}`,
      );
      return new UzumApiError(
        res.status,
        res.status === 403
          ? "Uzum bu server so'rovlarini rad etdi (HTTP 403, tarmoq himoyasi)"
          : `Uzum API xatosi (HTTP ${res.status})`,
      );
    }
    // assortment API xatolarni [{ path, msg }] ko'rinishida qaytaradi
    if (Array.isArray(data)) {
      return new UzumApiError(res.status, data.map((e) => `${e.path}: ${e.msg}`).join('; '));
    }
    const first = data?.errors?.[0];
    return new UzumApiError(
      res.status,
      first?.detailMessage || first?.message || data?.message || data?.error || `HTTP ${res.status}`,
      first?.code,
    );
  }

  private async storedToken(): Promise<string | null> {
    const user = await this.prisma.user.findFirst({ where: { uzumToken: { not: null } } });
    return user?.uzumToken ?? null;
  }

  /** Bir vaqtda kelgan bir nechta 401 uchun login faqat bir marta bajariladi. */
  private refreshToken(): Promise<string | null> {
    this.refreshing ??= this.login().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async login(): Promise<string | null> {
    const { AUTO_LOGIN, UZUM_USERNAME, UZUM_PASSWORD } = process.env;
    if (AUTO_LOGIN !== 'true' || !UZUM_USERNAME || !UZUM_PASSWORD) return null;

    const session = await this.auth.loginToUzum(UZUM_USERNAME, UZUM_PASSWORD);
    if (!session?.token) return null;

    const user = await this.prisma.user.findFirst({ where: { uzumToken: { not: null } } });
    if (user) {
      await this.prisma.user.update({ where: { id: user.id }, data: { uzumToken: session.token } });
    }
    this.logger.log('Uzum tokeni yangilandi');
    return session.token;
  }
}
