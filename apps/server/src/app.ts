import Fastify, { FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.js';
import type { DB } from './db.js';
import { registerAuth } from './auth.js';
import { registerAdmin } from './admin.js';
import { registerProjects } from './projects.js';
import { registerCollab } from './collab.js';
import { registerSync, Rooms } from './sync.js';
import { Quotas } from './quota.js';

export async function buildApp(cfg: Config, db: DB, opts: { logger?: boolean } = {}): Promise<{ app: FastifyInstance; rooms: Rooms }> {
  const app = Fastify({
    logger: opts.logger ?? true,
    // a hop count is valid at runtime; the type definitions only list boolean/string forms
    trustProxy: cfg.trustProxy as boolean | string,
    bodyLimit: 1024 * 1024,
  });

  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'", cfg.publicOrigin.replace(/^http/, 'ws')],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(cfg.cookieSecure ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    hsts: cfg.cookieSecure ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'no-referrer' },
  });
  await app.register(rateLimit, { global: true, max: cfg.rateLimit, timeWindow: '1 minute' });
  await app.register(websocket, { options: { maxPayload: cfg.maxWsMessageBytes } });

  // CSRF: state-changing API calls must come from our own origin and carry a header that a
  // cross-site form or simple request cannot set (cookies are also SameSite=Strict).
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/') || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    if (req.headers.origin !== cfg.publicOrigin || req.headers['x-pp'] !== '1')
      return reply.code(403).send({ error: 'Cross-site request blocked.' });
  });

  app.get('/api/health', async () => ({ ok: true }));
  registerAuth(app, db, cfg);
  const quotas = new Quotas(db, cfg);
  const rooms = registerSync(app, db, cfg, quotas);
  registerAdmin(app, db, cfg, rooms);
  registerProjects(app, db, cfg, rooms);
  registerCollab(app, db, rooms);

  if (cfg.staticDir && existsSync(join(cfg.staticDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: cfg.staticDir,
      wildcard: false,
      setHeaders(res, path) {
        if (path.endsWith('sw.js') || path.endsWith('.html') || path.endsWith('.webmanifest')) res.header('Cache-Control', 'no-cache');
        else if (path.includes('/assets/')) res.header('Cache-Control', 'public, max-age=31536000, immutable');
      },
    });
    // single-page app: unknown non-API paths get index.html
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/ws/') || req.method !== 'GET' || /\.\w+(\?|$)/.test(req.url)) return reply.code(404).send({ error: 'Not found.' });
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
    });
  }
  return { app, rooms };
}
