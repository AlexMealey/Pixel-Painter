import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import {
  generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse,
  type RegistrationResponseJSON, type AuthenticationResponseJSON, type AuthenticatorTransport,
} from '@simplewebauthn/server';
import type { Config } from './config.js';
import { DB, audit } from './db.js';
import { events } from './events.js';
import {
  randomToken, sha256, newId, hashPassword, verifyPassword, burnPasswordTime, USERNAME_RE, passwordProblem, isBreached,
  newTotpSecret, verifyTotp, totpUri, newRecoveryCodes, normalizeRecovery, normalizeInvite, safeEqual,
} from './security.js';

export interface SessionUser {
  id: string;
  username: string;
  isAdmin: boolean;
  sessionId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

interface UserRow {
  id: string; username: string; password_hash: string; pepper_version: number; totp_secret: string | null;
  totp_enabled: number; totp_last_counter: number; is_admin: number; disabled: number; created_at: number;
}

const GENERIC_LOGIN_ERROR = 'Wrong username or password.';
const LOCKED_ERROR = 'Too many failed attempts. Try again later.';
const TICKET_TTL = 5 * 60_000;
const CHALLENGE_TTL = 5 * 60_000;

/** Short-lived in-memory state: second-factor tickets and WebAuthn challenges. */
class Expiring<T> {
  private m = new Map<string, { v: T; exp: number }>();
  set(k: string, v: T, ttl: number) { this.sweep(); this.m.set(k, { v, exp: Date.now() + ttl }); }
  get(k: string): T | undefined { const e = this.m.get(k); if (!e) return; if (e.exp < Date.now()) { this.m.delete(k); return; } return e.v; }
  take(k: string): T | undefined { const v = this.get(k); this.m.delete(k); return v; }
  private sweep() { const now = Date.now(); if (this.m.size > 1000) for (const [k, e] of this.m) if (e.exp < now) this.m.delete(k); }
}

export function bad(reply: FastifyReply, code: number, error: string, extra: Record<string, unknown> = {}) {
  return reply.code(code).send({ error, ...extra });
}

export function requireUser(req: FastifyRequest, reply: FastifyReply): SessionUser | null {
  if (!req.user) { bad(reply, 401, 'Sign in first.'); return null; }
  return req.user;
}

export function registerAuth(app: FastifyInstance, db: DB, cfg: Config) {
  const tickets = new Expiring<{ userId: string; attempts: number }>();
  const challenges = new Expiring<{ challenge: string; userId?: string }>();
  let setupToken: string | null = null;

  const userCount = () => (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  if (userCount() === 0) {
    setupToken = cfg.setupToken ?? randomToken(24);
    app.log.warn(`No accounts yet. Create the admin account at: ${cfg.publicOrigin}/setup#${setupToken}`);
    console.log(`\n  ▶ First run: create the admin account at ${cfg.publicOrigin}/setup#${setupToken}\n`);
  }

  // ---------------------------------------------------------------- sessions

  const getUser = db.prepare('SELECT * FROM users WHERE id = ?');
  const getUserByName = db.prepare('SELECT * FROM users WHERE username = ?');

  function createSession(req: FastifyRequest, reply: FastifyReply, userId: string, method: string) {
    const token = randomToken(32);
    const now = Date.now();
    const expires = now + cfg.sessionDays * 86_400_000;
    db.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen, expires_at, ip, user_agent, method) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(sha256(token), userId, now, now, expires, req.ip, (req.headers['user-agent'] ?? '').slice(0, 300), method);
    reply.setCookie(cfg.cookieName, token, {
      httpOnly: true, secure: cfg.cookieSecure, sameSite: 'strict', path: '/', maxAge: cfg.sessionDays * 86_400,
    });
    audit(db, 'login', userId, req.ip, { method });
    const u = getUser.get(userId) as UserRow;
    return { user: publicUser(u) };
  }

  function publicUser(u: UserRow) {
    const passkeys = (db.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?').get(u.id) as { n: number }).n;
    return { id: u.id, username: u.username, isAdmin: !!u.is_admin, totpEnabled: !!u.totp_enabled, passkeys };
  }

  app.decorateRequest('user', null);
  app.addHook('onRequest', async (req) => {
    const token = req.cookies?.[cfg.cookieName];
    if (!token) return;
    const id = sha256(token);
    const row = db.prepare(`SELECT s.id, s.expires_at, s.last_seen, u.id AS user_id, u.username, u.is_admin, u.disabled
      FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`).get(id) as
      { id: string; expires_at: number; last_seen: number; user_id: string; username: string; is_admin: number; disabled: number } | undefined;
    const now = Date.now();
    if (!row || row.expires_at < now || row.disabled) {
      if (row) db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
      return;
    }
    // sliding expiry, written at most every 5 minutes
    if (now - row.last_seen > 300_000)
      db.prepare('UPDATE sessions SET last_seen = ?, expires_at = ? WHERE id = ?').run(now, now + cfg.sessionDays * 86_400_000, id);
    req.user = { id: row.user_id, username: row.username, isAdmin: !!row.is_admin, sessionId: id };
  });

  // ---------------------------------------------------------------- lockout

  const failKey = (k: string) => db.prepare('SELECT * FROM login_failures WHERE key = ?').get(k) as { count: number; locked_until: number; updated_at: number } | undefined;
  function isLocked(keys: string[]) {
    const now = Date.now();
    return keys.some((k) => (failKey(k)?.locked_until ?? 0) > now);
  }
  function recordFailure(keys: { key: string; threshold: number; baseMs: number }[]) {
    const now = Date.now();
    for (const { key, threshold, baseMs } of keys) {
      const row = failKey(key);
      // failures older than an hour start over
      const count = row && now - row.updated_at < 3_600_000 ? row.count + 1 : 1;
      const locked = count >= threshold ? now + Math.min(baseMs * 2 ** (count - threshold), 86_400_000) : 0;
      db.prepare('INSERT INTO login_failures (key, count, locked_until, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET count = excluded.count, locked_until = excluded.locked_until, updated_at = excluded.updated_at')
        .run(key, count, locked, now);
    }
  }
  const clearFailures = (key: string) => db.prepare('DELETE FROM login_failures WHERE key = ?').run(key);
  const lockKeys = (username: string, ip: string) => [
    { key: 'u:' + username.toLowerCase(), threshold: 5, baseMs: 15 * 60_000 },
    { key: 'ip:' + ip, threshold: 30, baseMs: 15 * 60_000 },
  ];

  const authLimit = { config: { rateLimit: { max: cfg.authRateLimit, timeWindow: '1 minute' } } };

  // ---------------------------------------------------------------- setup (first admin)

  app.get('/api/setup', async () => ({ needed: setupToken !== null && userCount() === 0 }));

  app.post<{ Body: { token: string; username: string; password: string } }>('/api/setup', authLimit, async (req, reply) => {
    const { token, username, password } = req.body ?? ({} as never);
    if (!setupToken || userCount() > 0) return bad(reply, 409, 'Setup is already done.');
    if (typeof token !== 'string' || !safeEqual(token, setupToken)) {
      audit(db, 'setup_failed', null, req.ip);
      return bad(reply, 403, 'That setup link is not valid. Check the server log for the current one.');
    }
    const problem = await validateNewAccount(username, password);
    if (problem) return bad(reply, 400, problem);
    const id = newId();
    db.prepare('INSERT INTO users (id, username, password_hash, pepper_version, is_admin, created_at) VALUES (?, ?, ?, ?, 1, ?)')
      .run(id, username, await hashPassword(password, cfg.pepper), cfg.pepperVersion, Date.now());
    setupToken = null;
    audit(db, 'admin_created', id, req.ip, { username });
    return createSession(req, reply, id, 'password');
  });

  async function validateNewAccount(username: unknown, password: unknown): Promise<string | null> {
    if (typeof username !== 'string' || !USERNAME_RE.test(username)) return 'Usernames are 3–32 characters: letters, numbers, dot, dash or underscore.';
    if (typeof password !== 'string') return 'Choose a password.';
    const p = passwordProblem(password, username);
    if (p) return p;
    if (getUserByName.get(username)) return 'That username is taken.';
    if (await isBreached(password, cfg.breachCheck)) return 'That password has appeared in a data breach. Please choose another one.';
    return null;
  }

  // ---------------------------------------------------------------- register with invite

  app.post<{ Body: { invite: string; username: string; password: string } }>('/api/auth/register', authLimit, async (req, reply) => {
    const { invite, username, password } = req.body ?? ({} as never);
    if (typeof invite !== 'string') return bad(reply, 400, 'An invite code is required.');
    const codeHash = sha256(normalizeInvite(invite));
    const inv = db.prepare('SELECT * FROM invites WHERE code_hash = ?').get(codeHash) as
      { id: string; expires_at: number; used_by: string | null; revoked: number } | undefined;
    if (!inv || inv.used_by || inv.revoked || inv.expires_at < Date.now()) {
      audit(db, 'invite_invalid', null, req.ip);
      return bad(reply, 400, 'That invite code is invalid, used or expired.');
    }
    const problem = await validateNewAccount(username, password);
    if (problem) return bad(reply, 400, problem);
    const id = newId();
    const passwordHash = await hashPassword(password, cfg.pepper);
    class InviteTaken extends Error {}
    try {
      db.transaction(() => {
        db.prepare('INSERT INTO users (id, username, password_hash, pepper_version, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(id, username, passwordHash, cfg.pepperVersion, Date.now());
        // claim the invite atomically so two sign-ups can't share it; rolls back the user if it was taken
        const r = db.prepare('UPDATE invites SET used_by = ?, used_at = ? WHERE id = ? AND used_by IS NULL AND revoked = 0').run(id, Date.now(), inv.id);
        if (r.changes !== 1) throw new InviteTaken();
      })();
    } catch (e) {
      if (e instanceof InviteTaken) return bad(reply, 400, 'That invite code is invalid, used or expired.');
      if (String(e).includes('UNIQUE')) return bad(reply, 400, 'That username is taken.');
      throw e;
    }
    audit(db, 'registered', id, req.ip, { username, invite: inv.id });
    return createSession(req, reply, id, 'password');
  });

  /** Choose a new password with a one-time reset code from the admin. Signs out every session. */
  app.post<{ Body: { code: string; password: string } }>('/api/auth/reset', authLimit, async (req, reply) => {
    const { code, password } = req.body ?? ({} as never);
    if (typeof code !== 'string' || typeof password !== 'string') return bad(reply, 400, 'Enter the reset code and a new password.');
    const r = db.prepare('SELECT id, user_id, expires_at, used_at FROM password_resets WHERE code_hash = ?').get(sha256(normalizeInvite(code))) as
      { id: string; user_id: string; expires_at: number; used_at: number | null } | undefined;
    if (!r || r.used_at || r.expires_at < Date.now()) {
      audit(db, 'password_reset_invalid', null, req.ip);
      return bad(reply, 400, 'That reset code is invalid, used or expired.');
    }
    const u = getUser.get(r.user_id) as UserRow;
    const p = passwordProblem(password, u.username) ?? ((await isBreached(password, cfg.breachCheck)) ? 'That password has appeared in a data breach. Please choose another one.' : null);
    if (p) return bad(reply, 400, p);
    const hash = await hashPassword(password, cfg.pepper);
    const claimed = db.transaction(() => {
      if (db.prepare('UPDATE password_resets SET used_at = ? WHERE id = ? AND used_at IS NULL').run(Date.now(), r.id).changes !== 1) return false;
      db.prepare('UPDATE users SET password_hash = ?, pepper_version = ? WHERE id = ?').run(hash, cfg.pepperVersion, u.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
      db.prepare('DELETE FROM login_failures WHERE key = ?').run('u:' + u.username.toLowerCase());
      return true;
    })();
    if (!claimed) return bad(reply, 400, 'That reset code is invalid, used or expired.');
    events.emit('user-sessions-ended', u.id);
    audit(db, 'password_reset', u.id, req.ip);
    return { ok: true, username: u.username };
  });

  // ---------------------------------------------------------------- password login (+ TOTP step)

  app.post<{ Body: { username: string; password: string } }>('/api/auth/login', authLimit, async (req, reply) => {
    const { username, password } = req.body ?? ({} as never);
    if (typeof username !== 'string' || typeof password !== 'string' || password.length > 1024) return bad(reply, 400, GENERIC_LOGIN_ERROR);
    const keys = lockKeys(username, req.ip);
    if (isLocked(keys.map((k) => k.key))) { audit(db, 'login_locked', null, req.ip, { username }); return bad(reply, 429, LOCKED_ERROR); }
    const u = getUserByName.get(username) as UserRow | undefined;
    const ok = u ? await verifyPassword(u.password_hash, password, cfg.pepper) : (await burnPasswordTime(password, cfg.pepper), false);
    if (!u || !ok) {
      recordFailure(keys);
      audit(db, 'login_failed', u?.id ?? null, req.ip, { username });
      return bad(reply, 401, GENERIC_LOGIN_ERROR);
    }
    if (u.disabled) { audit(db, 'login_disabled', u.id, req.ip); return bad(reply, 403, 'This account is disabled.'); }
    clearFailures(keys[0].key);
    if (u.totp_enabled) {
      const ticket = randomToken(24);
      tickets.set(ticket, { userId: u.id, attempts: 0 }, TICKET_TTL);
      return { totpRequired: true, ticket };
    }
    return createSession(req, reply, u.id, 'password');
  });

  app.post<{ Body: { ticket: string; code: string } }>('/api/auth/login/totp', authLimit, async (req, reply) => {
    const { ticket, code } = req.body ?? ({} as never);
    const t = typeof ticket === 'string' ? tickets.get(ticket) : undefined;
    if (!t) return bad(reply, 401, 'That sign-in attempt expired. Start again.');
    const u = getUser.get(t.userId) as UserRow;
    if (typeof code === 'string' && checkSecondFactor(u, code)) {
      tickets.take(ticket);
      return createSession(req, reply, u.id, 'password+totp');
    }
    t.attempts++;
    if (t.attempts >= 5) tickets.take(ticket);
    recordFailure([lockKeys(u.username, req.ip)[0]]);
    audit(db, 'totp_failed', u.id, req.ip);
    return bad(reply, 401, 'That code is not right.');
  });

  /** Accepts a current TOTP code (never the same one twice) or an unused recovery code. */
  function checkSecondFactor(u: UserRow, code: string): boolean {
    const c = code.replace(/\s/g, '');
    if (/^\d{6}$/.test(c) && u.totp_secret) {
      const counter = verifyTotp(u.totp_secret, c, u.totp_last_counter);
      if (counter !== null) { db.prepare('UPDATE users SET totp_last_counter = ? WHERE id = ?').run(counter, u.id); return true; }
      return false;
    }
    const h = sha256(normalizeRecovery(c));
    const r = db.prepare('UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL').run(Date.now(), u.id, h);
    if (r.changes === 1) { audit(db, 'recovery_code_used', u.id, null); return true; }
    return false;
  }

  app.post('/api/auth/logout', async (req, reply) => {
    if (req.user) { db.prepare('DELETE FROM sessions WHERE id = ?').run(req.user.sessionId); events.emit('session-ended', req.user.sessionId); }
    reply.clearCookie(cfg.cookieName, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req, reply) => {
    if (!req.user) return bad(reply, 401, 'Not signed in.');
    return { user: publicUser(getUser.get(req.user.id) as UserRow) };
  });

  // ---------------------------------------------------------------- account management

  app.post<{ Body: { current: string; next: string } }>('/api/auth/password', authLimit, async (req, reply) => {
    const me = requireUser(req, reply); if (!me) return;
    const u = getUser.get(me.id) as UserRow;
    const { current, next } = req.body ?? ({} as never);
    if (typeof current !== 'string' || !(await verifyPassword(u.password_hash, current, cfg.pepper))) {
      recordFailure([lockKeys(u.username, req.ip)[0]]);
      return bad(reply, 401, 'Your current password is not right.');
    }
    if (typeof next !== 'string') return bad(reply, 400, 'Choose a new password.');
    const p = passwordProblem(next, u.username) ?? ((await isBreached(next, cfg.breachCheck)) ? 'That password has appeared in a data breach. Please choose another one.' : null);
    if (p) return bad(reply, 400, p);
    db.prepare('UPDATE users SET password_hash = ?, pepper_version = ? WHERE id = ?').run(await hashPassword(next, cfg.pepper), cfg.pepperVersion, u.id);
    // sign out everywhere else
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(u.id, me.sessionId);
    events.emit('user-sessions-ended', u.id, me.sessionId);
    audit(db, 'password_changed', u.id, req.ip);
    return { ok: true };
  });

  app.get('/api/auth/sessions', async (req, reply) => {
    const me = requireUser(req, reply); if (!me) return;
    const rows = db.prepare('SELECT id, created_at AS createdAt, last_seen AS lastSeen, ip, user_agent AS userAgent, method FROM sessions WHERE user_id = ? ORDER BY last_seen DESC').all(me.id) as { id: string }[];
    return { sessions: rows.map((r) => ({ ...r, id: r.id.slice(0, 16), current: r.id === me.sessionId })) };
  });

  app.delete<{ Params: { id: string } }>('/api/auth/sessions/:id', async (req, reply) => {
    const me = requireUser(req, reply); if (!me) return;
    if (!/^[0-9a-f]{16}$/.test(req.params.id)) return bad(reply, 400, 'Bad session id.');
    const victims = db.prepare("SELECT id FROM sessions WHERE user_id = ? AND substr(id, 1, 16) = ?").all(me.id, req.params.id) as { id: string }[];
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND substr(id, 1, 16) = ?").run(me.id, req.params.id);
    for (const v of victims) events.emit('session-ended', v.id);
    audit(db, 'session_revoked', me.id, req.ip);
    return { ok: true };
  });

  // TOTP enrolment: setup returns a secret (not active yet); enable confirms with a code.
  app.post('/api/auth/totp/setup', async (req, reply) => {
    const me = requireUser(req, reply); if (!me) return;
    const u = getUser.get(me.id) as UserRow;
    if (u.totp_enabled) return bad(reply, 409, 'Two-factor authentication is already on.');
    const secret = newTotpSecret();
    db.prepare('UPDATE users SET totp_secret = ?, totp_last_counter = 0 WHERE id = ?').run(secret, u.id);
    const uri = totpUri(secret, u.username, cfg.rpName);
    return { secret, uri, qrSvg: await QRCode.toString(uri, { type: 'svg', margin: 1 }) };
  });

  app.post<{ Body: { code: string } }>('/api/auth/totp/enable', authLimit, async (req, reply) => {
    const me = requireUser(req, reply); if (!me) return;
    const u = getUser.get(me.id) as UserRow;
    if (u.totp_enabled || !u.totp_secret) return bad(reply, 409, 'Start two-factor setup first.');
    const counter = verifyTotp(u.totp_secret, String(req.body?.code ?? ''), 0);
    if (counter === null) return bad(reply, 400, 'That code is not right. Check the time on your device.');
    const codes = newRecoveryCodes();
    db.transaction(() => {
      db.prepare('UPDATE users SET totp_enabled = 1, totp_last_counter = ? WHERE id = ?').run(counter, u.id);
      db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(u.id);
      const ins = db.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)');
      for (const c of codes) ins.run(u.id, sha256(normalizeRecovery(c)));
    })();
    audit(db, 'totp_enabled', u.id, req.ip);
    return { recoveryCodes: codes };
  });

  app.post<{ Body: { password: string } }>('/api/auth/totp/disable', authLimit, async (req, reply) => {
    const me = requireUser(req, reply); if (!me) return;
    const u = getUser.get(me.id) as UserRow;
    if (!(await verifyPassword(u.password_hash, String(req.body?.password ?? ''), cfg.pepper))) return bad(reply, 401, 'Your password is not right.');
    db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?').run(u.id);
    db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(u.id);
    audit(db, 'totp_disabled', u.id, req.ip);
    return { ok: true };
  });

  // ---------------------------------------------------------------- passkeys (WebAuthn)

  const passkeysOf = (userId: string) => db.prepare('SELECT id, name, transports, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at').all(userId) as
    { id: string; name: string; transports: string | null; created_at: number; last_used_at: number | null }[];

  app.get('/api/auth/passkeys', async (req, reply) => {
    const me = requireUser(req, reply); if (!me) return;
    return { passkeys: passkeysOf(me.id).map((p) => ({ id: p.id, name: p.name, createdAt: p.created_at, lastUsedAt: p.last_used_at })) };
  });

  app.post('/api/auth/passkeys/options', async (req, reply) => {
    const me = requireUser(req, reply); if (!me) return;
    const options = await generateRegistrationOptions({
      rpName: cfg.rpName, rpID: cfg.rpId, userName: me.username, userID: new TextEncoder().encode(me.id),
      attestationType: 'none',
      excludeCredentials: passkeysOf(me.id).map((p) => ({ id: p.id, transports: p.transports ? JSON.parse(p.transports) as AuthenticatorTransport[] : undefined })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
    });
    challenges.set('reg:' + me.sessionId, { challenge: options.challenge, userId: me.id }, CHALLENGE_TTL);
    return options;
  });

  app.post<{ Body: { response: RegistrationResponseJSON; name?: string } }>('/api/auth/passkeys', async (req, reply) => {
    const me = requireUser(req, reply); if (!me) return;
    const ch = challenges.take('reg:' + me.sessionId);
    if (!ch) return bad(reply, 400, 'Passkey setup timed out. Try again.');
    try {
      const v = await verifyRegistrationResponse({
        response: req.body.response, expectedChallenge: ch.challenge, expectedOrigin: cfg.publicOrigin, expectedRPID: cfg.rpId,
        requireUserVerification: false,
      });
      if (!v.verified) return bad(reply, 400, 'The passkey could not be verified.');
      const c = v.registrationInfo.credential;
      const name = String(req.body.name ?? '').slice(0, 60) || 'Passkey';
      db.prepare('INSERT INTO passkeys (id, user_id, public_key, counter, transports, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(c.id, me.id, Buffer.from(c.publicKey), c.counter, JSON.stringify(c.transports ?? []), name, Date.now());
      audit(db, 'passkey_added', me.id, req.ip, { name });
      return { ok: true };
    } catch (e) {
      return bad(reply, 400, 'The passkey could not be verified: ' + (e as Error).message);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/auth/passkeys/:id', async (req, reply) => {
    const me = requireUser(req, reply); if (!me) return;
    db.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(req.params.id, me.id);
    audit(db, 'passkey_removed', me.id, req.ip);
    return { ok: true };
  });

  // Usernameless sign-in: the browser offers the user's discoverable passkeys.
  app.post('/api/auth/passkey-login/options', authLimit, async () => {
    const options = await generateAuthenticationOptions({ rpID: cfg.rpId, userVerification: 'preferred', allowCredentials: [] });
    const flow = randomToken(18);
    challenges.set('auth:' + flow, { challenge: options.challenge }, CHALLENGE_TTL);
    return { flow, options };
  });

  app.post<{ Body: { flow: string; response: AuthenticationResponseJSON } }>('/api/auth/passkey-login', authLimit, async (req, reply) => {
    const { flow, response } = req.body ?? ({} as never);
    const ch = typeof flow === 'string' ? challenges.take('auth:' + flow) : undefined;
    if (!ch || !response?.id) return bad(reply, 400, 'Passkey sign-in timed out. Try again.');
    const pk = db.prepare('SELECT * FROM passkeys WHERE id = ?').get(response.id) as
      { id: string; user_id: string; public_key: Buffer; counter: number; transports: string | null } | undefined;
    if (!pk) { audit(db, 'passkey_unknown', null, req.ip); return bad(reply, 401, 'That passkey is not registered here.'); }
    try {
      const v = await verifyAuthenticationResponse({
        response, expectedChallenge: ch.challenge, expectedOrigin: cfg.publicOrigin, expectedRPID: cfg.rpId, requireUserVerification: false,
        credential: { id: pk.id, publicKey: new Uint8Array(pk.public_key), counter: pk.counter, transports: pk.transports ? JSON.parse(pk.transports) : undefined },
      });
      if (!v.verified) throw new Error('not verified');
      db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(v.authenticationInfo.newCounter, Date.now(), pk.id);
    } catch {
      audit(db, 'passkey_failed', pk.user_id, req.ip);
      return bad(reply, 401, 'The passkey could not be verified.');
    }
    const u = getUser.get(pk.user_id) as UserRow;
    if (u.disabled) return bad(reply, 403, 'This account is disabled.');
    return createSession(req, reply, u.id, 'passkey');
  });

  return { getUser: (id: string) => getUser.get(id) as UserRow | undefined };
}
