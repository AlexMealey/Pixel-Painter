import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  staticDir: string | null;
  /** Public URL users reach the app at, e.g. https://pixels.example.com. Used for Origin checks and passkeys. */
  publicOrigin: string;
  rpId: string;
  rpName: string;
  /** Fastify trustProxy value: true, hop count, or comma-separated CIDRs/IPs of the reverse proxy. */
  trustProxy: boolean | number | string;
  pepper: Buffer;
  pepperVersion: number;
  cookieSecure: boolean;
  cookieName: string;
  sessionDays: number;
  maxCanvas: number;
  breachCheck: 'online' | 'off';
  /** Optional fixed setup token (otherwise a random one is printed on first start). */
  setupToken: string | null;
  maxWsMessageBytes: number;
  /** Sign-in/registration requests per IP per minute. */
  authRateLimit: number;
  rateLimit: number;
  /** Storage per user (their own projects) in MB; 0 = unlimited. Admins can change it at runtime. */
  defaultQuotaMb: number;
  production: boolean;
}

function readPepper(dataDir: string, production: boolean): Buffer {
  const file = process.env.PEPPER_FILE;
  let raw = file ? readFileSync(file, 'utf8').trim() : process.env.PEPPER?.trim();
  if (!raw) {
    if (production) {
      throw new Error('PEPPER_FILE (or PEPPER) must be set in production. Generate one with: openssl rand -base64 48');
    }
    // development only: keep a generated pepper next to the data so restarts still verify passwords
    const devFile = join(dataDir, 'dev-pepper');
    if (!existsSync(devFile)) writeFileSync(devFile, randomBytes(48).toString('base64'), { mode: 0o600 });
    raw = readFileSync(devFile, 'utf8').trim();
    console.warn('[config] PEPPER not set: using a generated development pepper. Never do this in production.');
  }
  const buf = Buffer.from(raw, 'utf8');
  if (buf.length < 32) throw new Error('The pepper must be at least 32 characters long');
  return buf;
}

function parseTrustProxy(v: string | undefined): boolean | number | string {
  if (!v || v === 'false') return false;
  if (v === 'true') return true;
  if (/^\d+$/.test(v)) return +v;
  return v;
}

export function loadConfig(env = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const dataDir = resolve(env.DATA_DIR ?? './data');
  mkdirSync(dataDir, { recursive: true });
  const publicOrigin = (env.PUBLIC_ORIGIN ?? 'http://localhost:8080').replace(/\/$/, '');
  const url = new URL(publicOrigin);
  const cookieSecure = url.protocol === 'https:';
  const staticDir = env.STATIC_DIR ? resolve(env.STATIC_DIR) : null;
  return {
    port: +(env.PORT ?? 8080),
    host: env.HOST ?? '0.0.0.0',
    dataDir,
    staticDir,
    publicOrigin,
    rpId: url.hostname,
    rpName: env.RP_NAME ?? 'Pixel Painter',
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    pepper: readPepper(dataDir, production),
    pepperVersion: +(env.PEPPER_VERSION ?? 1),
    cookieSecure,
    // the __Host- prefix forces Secure, path=/ and no Domain; it needs https
    cookieName: cookieSecure ? '__Host-pp_session' : 'pp_session',
    sessionDays: +(env.SESSION_DAYS ?? 30),
    maxCanvas: Math.min(+(env.MAX_CANVAS ?? 512), 1024),
    breachCheck: env.BREACH_CHECK === 'off' ? 'off' : 'online',
    setupToken: env.SETUP_TOKEN || null,
    maxWsMessageBytes: +(env.MAX_WS_MESSAGE_BYTES ?? 4 * 1024 * 1024),
    rateLimit: Math.max(1, +(env.RATE_LIMIT ?? 600) || 600),
    authRateLimit: Math.max(1, +(env.AUTH_RATE_LIMIT ?? 10) || 10),
    defaultQuotaMb: Math.max(0, +(env.DEFAULT_QUOTA_MB ?? 500) || 0),
    production,
  };
}
