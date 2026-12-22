import { AppError } from './errors.js';

/** Simple fixed-window rate limiter held in memory. */
export class RateLimiter {
  constructor({ limit, windowMs }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
    this.lastSweep = Date.now();
  }

  check(key) {
    const now = Date.now();
    if (now - this.lastSweep > this.windowMs) this.sweep(now);
    const recent = (this.hits.get(key) || []).filter((time) => now - time < this.windowMs);
    if (recent.length >= this.limit) {
      const retryAfter = Math.max(1, Math.ceil((this.windowMs - (now - recent[0])) / 1000));
      return { allowed: false, retryAfter };
    }
    recent.push(now);
    this.hits.set(key, recent);
    return { allowed: true, retryAfter: 0 };
  }

  sweep(now = Date.now()) {
    for (const [key, times] of this.hits) {
      const recent = times.filter((time) => now - time < this.windowMs);
      if (recent.length === 0) this.hits.delete(key);
      else this.hits.set(key, recent);
    }
    this.lastSweep = now;
  }
}

/** Non-blocking concurrency gate. */
export class Semaphore {
  constructor(limit) {
    this.limit = limit;
    this.active = 0;
  }

  tryAcquire() {
    if (this.active >= this.limit) return null;
    this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
    };
  }

  acquireOrThrow(retryAfter = 5) {
    const release = this.tryAcquire();
    if (!release) {
      throw new AppError('busy', 'Grabber is busy with other downloads right now.', {
        status: 503,
        hint: 'Wait a few seconds and try again.',
        retryAfter,
      });
    }
    return release;
  }
}
