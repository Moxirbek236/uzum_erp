export interface Config {
  port: number;
  secret: string;
  logLevel: string;
  maxConcurrency: number;
  maxQueue: number;
  maxSessions: number;
  sessionIdleMs: number;
  maxRetries: number;
  rateLimitPerMinute: number;
  /** Shuncha so'rovdan keyin Chromium bo'sh paytida qayta ochiladi: xotira yig'ilib qolmasligi uchun. */
  browserMaxRequests: number;
  startupProbe: boolean;
  executablePath?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const number = (name: string, fallback: number, min = 1) => {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min) {
      throw new Error(`${name} ${min} yoki undan katta butun son bo'lishi kerak`);
    }
    return value;
  };

  const secret = env.WORKER_SECRET?.trim() ?? '';
  if (secret.length < 32) throw new Error("WORKER_SECRET kamida 32 belgi bo'lishi kerak");

  return {
    port: number('PORT', 10000),
    secret,
    logLevel: env.LOG_LEVEL || 'info',
    maxConcurrency: number('MAX_CONCURRENCY', 2),
    maxQueue: number('MAX_QUEUE', 50, 0),
    maxSessions: number('MAX_SESSIONS', 5),
    sessionIdleMs: number('SESSION_IDLE_MINUTES', 15) * 60_000,
    maxRetries: number('MAX_RETRIES', 1, 0),
    rateLimitPerMinute: number('RATE_LIMIT_PER_MINUTE', 300),
    browserMaxRequests: number('BROWSER_MAX_REQUESTS', 1000),
    startupProbe: env.STARTUP_PROBE !== 'false',
    executablePath: env.CHROMIUM_EXECUTABLE_PATH || undefined,
  };
}
