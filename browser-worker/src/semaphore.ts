import { WorkerError } from './errors.js';

/** Bir vaqtdagi so'rovlar sonini cheklaydi; navbat to'lsa yoki kutish cho'zilsa darhol rad etadi. */
export class Semaphore {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly max: number,
    private readonly maxQueue: number,
  ) {}

  get stats() {
    return { active: this.active, queued: this.waiting.length };
  }

  async acquire(timeoutMs: number): Promise<() => void> {
    if (this.active < this.max) this.active++;
    else await this.wait(timeoutMs);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next)
        next(); // joy to'g'ridan-to'g'ri navbatdagiga o'tadi
      else this.active--;
    };
  }

  private wait(timeoutMs: number): Promise<void> {
    if (this.waiting.length >= this.maxQueue) {
      throw new WorkerError('WORKER_BUSY', "Browser worker band: navbat to'lgan");
    }
    return new Promise((resolve, reject) => {
      const start = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(start), 1);
        reject(new WorkerError('WORKER_BUSY', 'Browser worker band: navbatda kutish vaqti tugadi'));
      }, timeoutMs);
      this.waiting.push(start);
    });
  }
}
