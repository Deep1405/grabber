import { newId } from './ids.js';

/** In-memory, expiring key/value store. No database, no disk metadata. */
export class ExpiringStore {
  constructor({ ttlMs, maxEntries = 200, onExpire } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.onExpire = onExpire;
    this.map = new Map();
    this.timer = setInterval(() => this.sweep(), Math.min(60_000, Math.max(5_000, Math.floor(ttlMs / 2))));
    this.timer.unref?.();
  }

  create(value) {
    if (this.map.size >= this.maxEntries) {
      this.sweep();
      if (this.map.size >= this.maxEntries) {
        const oldest = this.map.keys().next().value;
        if (oldest !== undefined) this.delete(oldest);
      }
    }
    const id = newId();
    const now = Date.now();
    const entry = { ...value, id, createdAt: now, expiresAt: now + this.ttlMs };
    this.map.set(id, entry);
    return entry;
  }

  get(id) {
    if (typeof id !== 'string') return null;
    const entry = this.map.get(id);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.delete(id);
      return null;
    }
    return entry;
  }

  delete(id) {
    const entry = this.map.get(id);
    if (!entry) return;
    this.map.delete(id);
    try {
      this.onExpire?.(entry);
    } catch {
      /* cleanup must never throw */
    }
  }

  sweep() {
    const now = Date.now();
    for (const [id, entry] of this.map) {
      if (entry.expiresAt <= now) this.delete(id);
    }
  }

  stop() {
    clearInterval(this.timer);
  }
}
