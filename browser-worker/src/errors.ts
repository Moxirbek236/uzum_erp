export type ErrorCode =
  | 'INVALID_REQUEST'
  | 'UNAUTHORIZED'
  | 'TARGET_NOT_ALLOWED'
  | 'RATE_LIMITED'
  | 'WORKER_BUSY'
  | 'BROWSER_UNAVAILABLE'
  | 'ORIGIN_UNAVAILABLE'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_NETWORK'
  | 'RESPONSE_TOO_LARGE'
  | 'INTERNAL';

const HTTP_STATUS: Record<ErrorCode, number> = {
  INVALID_REQUEST: 400,
  UNAUTHORIZED: 401,
  TARGET_NOT_ALLOWED: 403,
  RATE_LIMITED: 429,
  WORKER_BUSY: 503,
  BROWSER_UNAVAILABLE: 503,
  ORIGIN_UNAVAILABLE: 502,
  UPSTREAM_TIMEOUT: 504,
  UPSTREAM_NETWORK: 502,
  RESPONSE_TOO_LARGE: 502,
  INTERNAL: 500,
};

/**
 * not_sent: so'rov Uzumga umuman ketmagan, uni qayta yuborish xavfsiz.
 * unknown: so'rov ketgan bo'lishi mumkin, yozuvchi amalni ko'r-ko'rona takrorlab bo'lmaydi.
 */
export type Outcome = 'not_sent' | 'unknown';

/** Kabinet sahifasining o'zi Cloudflare tekshiruvini so'radi. Uni yechmaymiz va qayta urinmaymiz. */
export class ChallengeError extends Error {
  constructor(readonly status: number) {
    super('seller.uzum.uz Cloudflare tekshiruvini talab qilyapti');
    this.name = 'ChallengeError';
  }
}

export class WorkerError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly outcome: Outcome = 'not_sent',
  ) {
    super(message);
    this.name = 'WorkerError';
  }

  get httpStatus(): number {
    return HTTP_STATUS[this.code];
  }
}
