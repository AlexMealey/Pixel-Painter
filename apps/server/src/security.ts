import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';

// ---------------------------------------------------------------- tokens

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function newId(): string {
  return randomBytes(9).toString('base64url');
}

// ---------------------------------------------------------------- passwords
/*
 * Passwords are peppered, then salted and hashed:
 *   argon2id( salt = 16 random bytes per user, password = HMAC-SHA256(pepper, password) )
 * The salt lives inside the encoded Argon2 hash; the pepper is a server secret that never touches the
 * database, so a stolen database alone is not enough to brute-force passwords.
 */
const ARGON = { algorithm: 2 /* Argon2id */, memoryCost: 65536, timeCost: 3, parallelism: 1, outputLen: 32 } as const;

function pepperize(password: string, pepper: Buffer): string {
  return createHmac('sha256', pepper).update(password.normalize('NFKC'), 'utf8').digest('base64');
}

export async function hashPassword(password: string, pepper: Buffer): Promise<string> {
  return argonHash(pepperize(password, pepper), { ...ARGON, salt: randomBytes(16) });
}

export async function verifyPassword(stored: string, password: string, pepper: Buffer): Promise<boolean> {
  try {
    return await argonVerify(stored, pepperize(password, pepper));
  } catch {
    return false;
  }
}

/** Used for unknown usernames so a login attempt takes the same time either way. */
let dummyHash: Promise<string> | null = null;
export async function burnPasswordTime(password: string, pepper: Buffer) {
  dummyHash ??= hashPassword(randomToken(), pepper);
  await verifyPassword(await dummyHash, password, pepper);
}

export const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{2,31}$/i;
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 256;

export function passwordProblem(password: string, username: string): string | null {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  if (password.toLowerCase().includes(username.toLowerCase())) return 'The password must not contain your username.';
  if (new Set(password).size < 4) return 'That password is too repetitive.';
  return null;
}

/**
 * Have I Been Pwned range check (k-anonymity): only the first 5 hex chars of the SHA-1 leave the
 * server. Fails open if the service is unreachable, so an outage never blocks sign-ups.
 */
export async function isBreached(password: string, mode: 'online' | 'off'): Promise<boolean> {
  if (mode === 'off') return false;
  const h = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
  try {
    const res = await fetch(`https://api.pwnedpasswords.com/range/${h.slice(0, 5)}`, {
      headers: { 'Add-Padding': 'true', 'User-Agent': 'pixel-painter-server' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return false;
    const suffix = h.slice(5);
    for (const line of (await res.text()).split('\n')) {
      const [s, count] = line.trim().split(':');
      if (s === suffix && +count > 0) return true;
    }
    return false;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- TOTP (RFC 6238, SHA-1, 6 digits, 30 s)

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/=+$|\s/g, '');
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('bad base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const newTotpSecret = () => base32Encode(randomBytes(20));

export function totpAt(secret: string, counter: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const off = mac[mac.length - 1] & 15;
  const bin = ((mac[off] & 127) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

export const totpCounter = (now = Date.now()) => Math.floor(now / 30_000);

/**
 * Check a code against the current step ±1. Returns the matched counter (to store, so the same code
 * can't be replayed) or null.
 */
export function verifyTotp(secret: string, code: string, lastCounter: number, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const c = totpCounter(now);
  for (const k of [c - 1, c, c + 1]) if (k > lastCounter && safeEqual(totpAt(secret, k), code)) return k;
  return null;
}

export function totpUri(secret: string, username: string, issuer: string) {
  const label = encodeURIComponent(`${issuer}:${username}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

/** Recovery codes look like "k7qp-2m9x-vt4c". */
export function newRecoveryCodes(n = 10): string[] {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: n }, () => {
    const b = randomBytes(12);
    const chars = Array.from(b, (x) => alphabet[x % alphabet.length]).join('');
    return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  });
}

export const normalizeRecovery = (code: string) => code.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Invite codes: 20 random bytes, base32, grouped for readability. */
export function newInviteCode(): string {
  return base32Encode(randomBytes(15)).match(/.{1,6}/g)!.join('-');
}
export const normalizeInvite = (code: string) => code.toUpperCase().replace(/[^A-Z2-7]/g, '');
