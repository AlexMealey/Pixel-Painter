import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createReadStream, createWriteStream, mkdirSync, readdirSync, statSync, statfsSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import type { Config } from './config.js';
import { DB, audit, getSetting, setSetting } from './db.js';
import { bad, requireUser, SessionUser } from './auth.js';
import { newId, newInviteCode, normalizeInvite, sha256 } from './security.js';
import { events } from './events.js';
import type { Rooms } from './sync.js';

const BACKUP_RE = /^pixel-painter-\d{8}-\d{6}\.db\.gz$/;
const RESET_DAYS = 2;

function requireAdmin(req: FastifyRequest, reply: FastifyReply): SessionUser | null {
  const me = requireUser(req, reply);
  if (!me) return null;
  if (!me.isAdmin) { bad(reply, 403, 'Admins only.'); return null; }
  return me;
}

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/** Consistent online copy of the database (SQLite backup API), gzipped into DATA_DIR/backups. */
export async function createBackup(db: DB, dataDir: string): Promise<{ name: string; bytes: number }> {
  const dir = join(dataDir, 'backups');
  mkdirSync(dir, { recursive: true });
  const name = `pixel-painter-${stamp()}.db.gz`;
  const raw = join(dir, name.slice(0, -3) + '.tmp');
  await db.backup(raw);
  try {
    await pipeline(createReadStream(raw), createGzip({ level: 6 }), createWriteStream(join(dir, name)));
  } finally {
    unlinkSync(raw);
  }
  return { name, bytes: statSync(join(dir, name)).size };
}

export function listBackups(dataDir: string) {
  const dir = join(dataDir, 'backups');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => BACKUP_RE.test(n)).map((name) => {
    const st = statSync(join(dir, name));
    return { name, bytes: st.size, createdAt: st.mtimeMs };
  }).sort((a, b) => b.createdAt - a.createdAt);
}

function pruneBackups(dataDir: string, keep: number) {
  for (const b of listBackups(dataDir).slice(Math.max(1, keep))) unlinkSync(join(dataDir, 'backups', b.name));
}

export function registerAdmin(app: FastifyInstance, db: DB, cfg: Config, rooms: Rooms) {
  const userExists = (id: string) => !!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id);

  // ---------------------------------------------------------------- invites

  app.get('/api/admin/invites', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const invites = db.prepare(`SELECT i.id, i.note, i.created_at AS createdAt, i.expires_at AS expiresAt, i.used_at AS usedAt, i.revoked,
      u.username AS usedBy, c.username AS createdBy FROM invites i LEFT JOIN users u ON u.id = i.used_by LEFT JOIN users c ON c.id = i.created_by
      ORDER BY i.created_at DESC LIMIT 500`).all();
    return { invites };
  });

  app.post<{ Body: { note?: string; days?: number } }>('/api/admin/invites', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return;
    const days = Math.min(90, Math.max(1, Math.round(+(req.body?.days ?? 7)) || 7));
    const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 120) : null;
    const code = newInviteCode();
    const id = newId();
    const now = Date.now();
    db.prepare('INSERT INTO invites (id, code_hash, note, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, sha256(normalizeInvite(code)), note, me.id, now, now + days * 86_400_000);
    audit(db, 'invite_created', me.id, req.ip, { id, days });
    // the code is only ever shown here; the server keeps just its hash
    return { id, code, expiresAt: now + days * 86_400_000 };
  });

  app.delete<{ Params: { id: string } }>('/api/admin/invites/:id', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return;
    db.prepare('UPDATE invites SET revoked = 1 WHERE id = ? AND used_by IS NULL').run(req.params.id);
    audit(db, 'invite_revoked', me.id, req.ip, { id: req.params.id });
    return { ok: true };
  });

  // ---------------------------------------------------------------- users

  app.get('/api/admin/users', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const users = db.prepare(`SELECT u.id, u.username, u.is_admin AS isAdmin, u.disabled, u.totp_enabled AS totpEnabled, u.created_at AS createdAt,
      u.quota_mb AS quotaMb,
      (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeys,
      (SELECT MAX(last_seen) FROM sessions s WHERE s.user_id = u.id) AS lastSeen,
      (SELECT COUNT(*) FROM projects p WHERE p.owner_id = u.id) AS projects
      FROM users u ORDER BY u.created_at`).all() as { id: string }[];
    return { users: users.map((u) => ({ ...u, usageBytes: rooms.quotas.usage(u.id) })), defaultQuotaMb: rooms.quotas.defaultMb() };
  });

  app.post<{ Params: { id: string }; Body: { disabled: boolean } }>('/api/admin/users/:id/disabled', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return;
    if (req.params.id === me.id) return bad(reply, 400, 'You cannot disable your own account.');
    const disabled = !!req.body?.disabled;
    db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, req.params.id);
    if (disabled) {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.params.id);
      events.emit('user-sessions-ended', req.params.id);
    }
    audit(db, disabled ? 'user_disabled' : 'user_enabled', me.id, req.ip, { user: req.params.id });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/admin/users/:id/signout', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return;
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.params.id);
    events.emit('user-sessions-ended', req.params.id);
    audit(db, 'user_signed_out', me.id, req.ip, { user: req.params.id });
    return { ok: true };
  });

  /** One-time code that lets a user who forgot their password choose a new one (no email on this server). */
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/reset', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return;
    if (!userExists(req.params.id)) return bad(reply, 404, 'User not found.');
    const code = newInviteCode();
    const now = Date.now();
    db.prepare('UPDATE password_resets SET expires_at = 0 WHERE user_id = ? AND used_at IS NULL').run(req.params.id); // older codes stop working
    db.prepare('INSERT INTO password_resets (id, code_hash, user_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(newId(), sha256(normalizeInvite(code)), req.params.id, me.id, now, now + RESET_DAYS * 86_400_000);
    audit(db, 'password_reset_issued', me.id, req.ip, { user: req.params.id });
    return { code, expiresAt: now + RESET_DAYS * 86_400_000 };
  });

  /** For someone who lost their authenticator and passkeys: remove them so the password alone works again. */
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/reset-2fa', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return;
    db.transaction(() => {
      db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last_counter = 0 WHERE id = ?').run(req.params.id);
      db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(req.params.id);
      db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(req.params.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.params.id);
    })();
    events.emit('user-sessions-ended', req.params.id);
    audit(db, 'two_factor_reset', me.id, req.ip, { user: req.params.id });
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: { isAdmin: boolean } }>('/api/admin/users/:id/admin', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return;
    if (req.params.id === me.id) return bad(reply, 400, 'You can’t change your own admin rights.');
    db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(req.body?.isAdmin ? 1 : 0, req.params.id);
    audit(db, req.body?.isAdmin ? 'admin_granted' : 'admin_revoked', me.id, req.ip, { user: req.params.id });
    return { ok: true };
  });

  app.put<{ Params: { id: string }; Body: { quotaMb: number | null } }>('/api/admin/users/:id/quota', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return;
    const q = req.body?.quotaMb;
    if (q !== null && !(Number.isInteger(q) && q >= 0 && q <= 1_000_000)) return bad(reply, 400, 'Quota is a whole number of MB (0 = unlimited), or empty for the default.');
    db.prepare('UPDATE users SET quota_mb = ? WHERE id = ?').run(q, req.params.id);
    rooms.quotas.invalidate(req.params.id);
    audit(db, 'quota_changed', me.id, req.ip, { user: req.params.id, quotaMb: q });
    return { ok: true };
  });

  /** Delete an account and the projects it owns. The request repeats the username as confirmation. */
  app.delete<{ Params: { id: string }; Body: { confirm: string } }>('/api/admin/users/:id', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return;
    if (req.params.id === me.id) return bad(reply, 400, 'You can’t delete your own account.');
    const u = db.prepare('SELECT username FROM users WHERE id = ?').get(req.params.id) as { username: string } | undefined;
    if (!u) return bad(reply, 404, 'User not found.');
    if (req.body?.confirm !== u.username) return bad(reply, 400, 'Type the username to confirm.');
    const drawings = db.prepare('SELECT d.id FROM drawings d JOIN projects p ON p.id = d.project_id WHERE p.owner_id = ?').all(req.params.id) as { id: string }[];
    for (const d of drawings) rooms.close(d.id, 'deleted');
    events.emit('user-sessions-ended', req.params.id);
    db.transaction(() => {
      db.prepare('DELETE FROM projects WHERE owner_id = ?').run(req.params.id);
      db.prepare('UPDATE invites SET created_by = NULL WHERE created_by = ?').run(req.params.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id);
    })();
    rooms.quotas.invalidate(req.params.id);
    audit(db, 'user_deleted', me.id, req.ip, { user: req.params.id, username: u.username, drawings: drawings.length });
    return { ok: true };
  });

  // ---------------------------------------------------------------- audit log

  app.get<{ Querystring: { before?: string; kind?: string; user?: string; limit?: string } }>('/api/admin/audit', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const where = ['a.id < ?'];
    const args: (string | number)[] = [req.query.before ? +req.query.before : Number.MAX_SAFE_INTEGER];
    if (req.query.kind) { where.push('a.kind = ?'); args.push(req.query.kind); }
    if (req.query.user) { where.push('u.username = ?'); args.push(req.query.user); }
    const limit = Math.min(500, Math.max(1, +(req.query.limit ?? 100) || 100));
    const entries = db.prepare(`SELECT a.id, a.time, a.kind, a.ip, a.detail, u.username FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT ?`).all(...args, limit);
    const kinds = (db.prepare('SELECT DISTINCT kind FROM audit_log ORDER BY kind').all() as { kind: string }[]).map((k) => k.kind);
    return { entries, kinds };
  });

  // ---------------------------------------------------------------- storage, settings, backups

  app.get('/api/admin/storage', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const size = (f: string) => { try { return statSync(join(cfg.dataDir, f)).size; } catch { return 0; } };
    const sum = (sql: string) => (db.prepare(sql).get() as { n: number | null }).n ?? 0;
    let free: number | null = null, total: number | null = null;
    try { const s = statfsSync(cfg.dataDir); free = s.bavail * s.bsize; total = s.blocks * s.bsize; } catch { /* not supported */ }
    return {
      databaseBytes: size('pixel-painter.db') + size('pixel-painter.db-wal'),
      drawingsBytes: sum('SELECT COALESCE(SUM(LENGTH(state)), 0) + COALESCE(SUM(LENGTH(thumb)), 0) AS n FROM drawings'),
      historyBytes: sum('SELECT SUM(LENGTH(data)) AS n FROM doc_updates'),
      versionsBytes: sum('SELECT SUM(LENGTH(state)) AS n FROM snapshots'),
      backupsBytes: listBackups(cfg.dataDir).reduce((n, b) => n + b.bytes, 0),
      diskFreeBytes: free, diskTotalBytes: total,
      counts: {
        users: sum('SELECT COUNT(*) AS n FROM users'), projects: sum('SELECT COUNT(*) AS n FROM projects'), drawings: sum('SELECT COUNT(*) AS n FROM drawings'),
      },
    };
  });

  const settings = () => ({
    defaultQuotaMb: rooms.quotas.defaultMb(),
    backupEveryHours: +(getSetting(db, 'backup_every_hours') ?? 0),
    backupKeep: +(getSetting(db, 'backup_keep') ?? 7),
  });

  app.get('/api/admin/settings', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    return settings();
  });

  app.put<{ Body: { defaultQuotaMb?: number; backupEveryHours?: number; backupKeep?: number } }>('/api/admin/settings', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return;
    const b = req.body ?? {};
    const intIn = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
    if (b.defaultQuotaMb !== undefined && !intIn(b.defaultQuotaMb, 0, 1_000_000)) return bad(reply, 400, 'Default quota is a whole number of MB (0 = unlimited).');
    if (b.backupEveryHours !== undefined && !intIn(b.backupEveryHours, 0, 24 * 30)) return bad(reply, 400, 'Backup interval is 0 (off) to 720 hours.');
    if (b.backupKeep !== undefined && !intIn(b.backupKeep, 1, 365)) return bad(reply, 400, 'Keep 1 to 365 backups.');
    if (b.defaultQuotaMb !== undefined) { setSetting(db, 'default_quota_mb', String(b.defaultQuotaMb)); rooms.quotas.invalidate(); }
    if (b.backupEveryHours !== undefined) setSetting(db, 'backup_every_hours', String(b.backupEveryHours));
    if (b.backupKeep !== undefined) setSetting(db, 'backup_keep', String(b.backupKeep));
    audit(db, 'settings_changed', me.id, req.ip, b);
    return settings();
  });

  app.get('/api/admin/backups', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    return { backups: listBackups(cfg.dataDir) };
  });

  app.post('/api/admin/backups', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return;
    rooms.saveAll();
    const b = await createBackup(db, cfg.dataDir);
    pruneBackups(cfg.dataDir, settings().backupKeep);
    audit(db, 'backup_created', me.id, req.ip, { name: b.name });
    return b;
  });

  app.get<{ Params: { name: string } }>('/api/admin/backups/:name', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return;
    if (!BACKUP_RE.test(req.params.name)) return bad(reply, 400, 'Bad backup name.');
    const file = join(cfg.dataDir, 'backups', req.params.name);
    if (!existsSync(file)) return bad(reply, 404, 'Backup not found.');
    audit(db, 'backup_downloaded', me.id, req.ip, { name: req.params.name });
    return reply.header('Content-Type', 'application/gzip')
      .header('Content-Disposition', `attachment; filename="${req.params.name}"`)
      .header('Cache-Control', 'no-store')
      .send(createReadStream(file));
  });

  app.delete<{ Params: { name: string } }>('/api/admin/backups/:name', async (req, reply) => {
    const me = requireAdmin(req, reply); if (!me) return;
    if (!BACKUP_RE.test(req.params.name)) return bad(reply, 400, 'Bad backup name.');
    const file = join(cfg.dataDir, 'backups', req.params.name);
    if (existsSync(file)) unlinkSync(file);
    audit(db, 'backup_deleted', me.id, req.ip, { name: req.params.name });
    return { ok: true };
  });

  // scheduled backups: checked every 10 minutes
  const timer = setInterval(() => {
    const s = settings();
    if (!s.backupEveryHours) return;
    const last = listBackups(cfg.dataDir)[0]?.createdAt ?? 0;
    if (Date.now() - last < s.backupEveryHours * 3_600_000) return;
    rooms.saveAll();
    createBackup(db, cfg.dataDir)
      .then((b) => { pruneBackups(cfg.dataDir, s.backupKeep); audit(db, 'backup_created', null, null, { name: b.name, scheduled: true }); })
      .catch((e) => app.log.error({ err: e }, 'scheduled backup failed'));
  }, 10 * 60_000);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
}
