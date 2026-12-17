import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from './config.js';
import { DB, audit } from './db.js';
import { bad, requireUser, SessionUser } from './auth.js';
import { newId, newInviteCode, normalizeInvite, sha256 } from './security.js';
import { events } from './events.js';

function requireAdmin(req: FastifyRequest, reply: FastifyReply): SessionUser | null {
  const me = requireUser(req, reply);
  if (!me) return null;
  if (!me.isAdmin) { bad(reply, 403, 'Admins only.'); return null; }
  return me;
}

/** Phase 2 admin API: invites and a basic user list. (Audit log, quotas, backups arrive in phase 3.) */
export function registerAdmin(app: FastifyInstance, db: DB, _cfg: Config) {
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

  app.get('/api/admin/users', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const users = db.prepare(`SELECT u.id, u.username, u.is_admin AS isAdmin, u.disabled, u.totp_enabled AS totpEnabled, u.created_at AS createdAt,
      (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeys,
      (SELECT MAX(last_seen) FROM sessions s WHERE s.user_id = u.id) AS lastSeen
      FROM users u ORDER BY u.created_at`).all();
    return { users };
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
}
