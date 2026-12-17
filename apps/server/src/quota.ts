import type { Config } from './config.js';
import { DB, getSetting } from './db.js';

const CACHE_MS = 60_000;

/**
 * Storage quotas: everything stored for a user's own projects (current state, edit history,
 * versions and thumbnails) counts against the owner's quota. 0 means unlimited.
 */
export class Quotas {
  private cache = new Map<string, { bytes: number; at: number }>();
  constructor(private db: DB, private cfg: Config) {}

  usage(userId: string): number {
    const q = (sql: string) => (this.db.prepare(sql).get(userId) as { n: number | null }).n ?? 0;
    return q(`SELECT COALESCE(SUM(LENGTH(d.state)), 0) + COALESCE(SUM(LENGTH(d.thumb)), 0) AS n FROM drawings d JOIN projects p ON p.id = d.project_id WHERE p.owner_id = ?`)
      + q(`SELECT SUM(LENGTH(u.data)) AS n FROM doc_updates u JOIN drawings d ON d.id = u.drawing_id JOIN projects p ON p.id = d.project_id WHERE p.owner_id = ?`)
      + q(`SELECT SUM(LENGTH(s.state)) AS n FROM snapshots s JOIN drawings d ON d.id = s.drawing_id JOIN projects p ON p.id = d.project_id WHERE p.owner_id = ?`);
  }

  defaultMb(): number {
    const s = getSetting(this.db, 'default_quota_mb');
    return s !== null ? +s : this.cfg.defaultQuotaMb;
  }

  limitBytes(userId: string): number {
    const row = this.db.prepare('SELECT quota_mb FROM users WHERE id = ?').get(userId) as { quota_mb: number | null } | undefined;
    const mb = row?.quota_mb ?? this.defaultMb();
    return mb > 0 ? mb * 1024 * 1024 : 0;
  }

  /** True when the user's projects use more than their quota (cached for a minute). */
  over(userId: string): boolean {
    const limit = this.limitBytes(userId);
    if (!limit) return false;
    const now = Date.now();
    let c = this.cache.get(userId);
    if (!c || now - c.at > CACHE_MS) { c = { bytes: this.usage(userId), at: now }; this.cache.set(userId, c); }
    return c.bytes > limit;
  }

  invalidate(userId?: string) { if (userId) this.cache.delete(userId); else this.cache.clear(); }
}

export const QUOTA_ERROR = 'The project owner’s storage is full. Ask them (or the admin) to free space or raise the limit.';
