import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { buildApp } from './app.js';

const cfg = loadConfig();
const db = openDb(cfg.dataDir);
const { app, rooms } = await buildApp(cfg, db);

const shutdown = async (sig: string) => {
  app.log.info(`${sig}: saving and shutting down`);
  rooms.saveAll();
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ port: cfg.port, host: cfg.host });
app.log.info(`Pixel Painter server at ${cfg.publicOrigin} (data: ${cfg.dataDir})`);
