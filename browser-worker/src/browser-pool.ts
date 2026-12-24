import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright';
import { isUzumHost } from './allowlist.js';
import type { Config } from './config.js';
import { WorkerError } from './errors.js';
import { isChallenge, parseCookies } from './headers.js';

const ORIGIN_URL = 'https://seller.uzum.uz/';
const SKIPPED_RESOURCES = new Set(['image', 'media', 'font', 'stylesheet']);

export interface Credential {
  accountId: string;
  authorization?: string;
  cookie?: string;
}

export interface Tab {
  page: Page;
  /** Brauzer tarmoq qatlami: sahifaga CORS sabab ko'rinmaydigan javoblarning holati ham shu yerda bilinadi. */
  network: CDPSession;
}

interface Session {
  key: string;
  context: Promise<BrowserContext>;
  idleTabs: Tab[];
  busy: number;
  lastUsed: number;
  expired: boolean;
}

export interface Lease {
  tab: Tab;
  /** Sahifani qaytaradi. healthy=false bo'lsa sahifa yopiladi va qayta ishlatilmaydi. */
  release(healthy: boolean): Promise<void>;
  /** Uzum 401 qaytardi: sessiya bo'shagach butunlay yopiladi. */
  expire(): void;
}

/** Bitta Chromium jarayoni va har bir hisob uchun alohida, bir-biridan ajratilgan kontekstlar. */
export class BrowserPool {
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;
  private readonly sessions = new Map<string, Session>();
  private servedByBrowser = 0;
  private closed = false;
  launches = 0;
  crashes = 0;

  constructor(
    private readonly config: Config,
    private readonly log: FastifyBaseLogger,
    /** Faqat testlar uchun: soxta Uzum serveriga yo'naltirish. */
    private readonly testOptions: { args?: string[]; ignoreHTTPSErrors?: boolean } = {},
  ) {}

  get stats() {
    return {
      browserConnected: this.connected,
      launches: this.launches,
      crashes: this.crashes,
      sessions: this.sessions.size,
      servedByBrowser: this.servedByBrowser,
    };
  }

  get connected(): boolean {
    return this.browser?.isConnected() ?? false;
  }

  async start(): Promise<void> {
    await this.getBrowser();
  }

  async acquire(credential: Credential, timeoutMs: number): Promise<Lease> {
    const session = await this.getSession(credential);
    session.busy++;
    session.lastUsed = Date.now();
    this.servedByBrowser++;
    let tab: Tab;
    try {
      tab = session.idleTabs.pop() ?? (await this.openTab(session, timeoutMs));
    } catch (err) {
      session.busy--;
      // Kontekst buzilgan bo'lishi mumkin: keyingi urinish yangisini ochadi
      if (session.busy === 0) await this.closeSession(session);
      if (err instanceof WorkerError) throw err;
      throw new WorkerError('ORIGIN_UNAVAILABLE', `Kabinet sahifasi ochilmadi: ${reason(err)}`);
    }
    return {
      tab,
      expire: () => {
        session.expired = true;
        if (this.sessions.get(session.key) === session) this.sessions.delete(session.key);
      },
      release: async (healthy) => {
        session.busy--;
        session.lastUsed = Date.now();
        if (healthy && !session.expired && !tab.page.isClosed()) session.idleTabs.push(tab);
        else await tab.page.close().catch(() => undefined);
        if (session.expired && session.busy === 0) await this.closeSession(session);
        await this.recycleIfDue();
      },
    };
  }

  /** Uzoq ishlatilmagan sessiyalarni yopadi. */
  async cleanup(now = Date.now()): Promise<number> {
    const stale = [...this.sessions.values()].filter(
      (s) => s.busy === 0 && now - s.lastUsed >= this.config.sessionIdleMs,
    );
    await Promise.all(stale.map((s) => this.closeSession(s)));
    return stale.length;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.browser?.close().catch(() => undefined);
  }

  private async getBrowser(): Promise<Browser> {
    if (this.closed) throw new WorkerError('BROWSER_UNAVAILABLE', "Worker to'xtayapti");
    if (this.browser?.isConnected()) return this.browser;
    this.launching ??= this.launch().finally(() => {
      this.launching = null;
    });
    return this.launching;
  }

  private async launch(): Promise<Browser> {
    let browser: Browser;
    try {
      browser = await chromium.launch({
        executablePath: this.config.executablePath,
        // Konteynerda /dev/shm kichik bo'ladi
        args: ['--disable-dev-shm-usage', '--disable-gpu', ...(this.testOptions.args ?? [])],
      });
    } catch (err) {
      throw new WorkerError('BROWSER_UNAVAILABLE', `Chromium ishga tushmadi: ${reason(err)}`);
    }
    this.browser = browser;
    this.launches++;
    this.servedByBrowser = 0;
    this.log.info({ event: 'browser.launched', version: browser.version(), launches: this.launches });
    browser.on('disconnected', () => {
      // Rejali yopishda this.browser oldindan almashtiriladi, shuning uchun bu faqat qulash
      if (this.browser !== browser || this.closed) return;
      this.crashes++;
      this.browser = null;
      this.sessions.clear();
      this.log.error({ event: 'browser.crashed', crashes: this.crashes });
    });
    return browser;
  }

  private async getSession(credential: Credential): Promise<Session> {
    const browser = await this.getBrowser();
    const key = sessionKey(credential);
    const existing = this.sessions.get(key);
    if (existing) return existing;

    if (this.sessions.size >= this.config.maxSessions) {
      const oldest = [...this.sessions.values()].filter((s) => s.busy === 0).sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (!oldest) throw new WorkerError('WORKER_BUSY', 'Browser worker band: hamma sessiyalar ishlatilmoqda');
      this.sessions.delete(oldest.key);
      void this.closeSession(oldest);
    }
    const session: Session = {
      key,
      context: this.openContext(browser, credential),
      idleTabs: [],
      busy: 0,
      lastUsed: Date.now(),
      expired: false,
    };
    session.context.catch(() => this.sessions.delete(key));
    this.sessions.set(key, session);
    this.log.info({ event: 'session.opened', session: key.slice(0, 8), sessions: this.sessions.size });
    return session;
  }

  private async openContext(browser: Browser, credential: Credential): Promise<BrowserContext> {
    const context = await browser.newContext({
      locale: 'uz-UZ',
      timezoneId: 'Asia/Tashkent',
      serviceWorkers: 'block',
      acceptDownloads: false,
      ignoreHTTPSErrors: this.testOptions.ignoreHTTPSErrors,
    });
    await context.route('**/*', (route) => {
      const request = route.request();
      return isUzumHost(request.url()) && !SKIPPED_RESOURCES.has(request.resourceType())
        ? route.continue()
        : route.abort();
    });
    if (credential.cookie) {
      await context.addCookies(
        parseCookies(credential.cookie).map((c) => ({
          ...c,
          domain: '.uzum.uz',
          path: '/',
          secure: true,
          httpOnly: true,
          sameSite: 'None' as const,
        })),
      );
    }
    return context;
  }

  /** So'rovlar kabinetning o'z sahifasidan (seller.uzum.uz) ketishi uchun uni bir marta ochadi. */
  private async openTab(session: Session, timeoutMs: number): Promise<Tab> {
    const context = await session.context;
    const page = await context.newPage();
    try {
      const response = await page.goto(ORIGIN_URL, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      const status = response?.status() ?? 0;
      if (response && status >= 400) {
        const body = await response.text().catch(() => '');
        const challenged = isChallenge(status, response.headers(), body);
        this.log.warn({ event: 'origin.refused', status, challenged });
        throw new WorkerError(
          'ORIGIN_UNAVAILABLE',
          challenged
            ? 'seller.uzum.uz Cloudflare tekshiruvini talab qilyapti'
            : `seller.uzum.uz HTTP ${status} qaytardi`,
        );
      }
      const network = await context.newCDPSession(page);
      await network.send('Network.enable');
      return { page, network };
    } catch (err) {
      await page.close().catch(() => undefined);
      throw err;
    }
  }

  private async closeSession(session: Session): Promise<void> {
    if (this.sessions.get(session.key) === session) this.sessions.delete(session.key);
    await session.context.then((c) => c.close()).catch(() => undefined);
    this.log.info({ event: 'session.closed', session: session.key.slice(0, 8), sessions: this.sessions.size });
  }

  private async recycleIfDue(): Promise<void> {
    if (this.servedByBrowser < this.config.browserMaxRequests) return;
    if ([...this.sessions.values()].some((s) => s.busy > 0)) return;
    const old = this.browser;
    this.browser = null;
    this.sessions.clear();
    this.servedByBrowser = 0;
    this.log.info({ event: 'browser.recycled' });
    await old?.close().catch(() => undefined);
  }
}

/**
 * Kalitga token/cookie ham kiradi: chaqiruvchi accountId'ni adashtirsa ham
 * bir hisobning sessiyasi boshqa token bilan ishlatilmaydi.
 */
function sessionKey({ accountId, authorization = '', cookie = '' }: Credential): string {
  return createHash('sha256')
    .update(JSON.stringify([accountId, authorization, cookie]))
    .digest('hex');
}

function reason(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split('\n')[0].slice(0, 200);
}
