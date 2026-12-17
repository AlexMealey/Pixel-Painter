// Starts the built server with a fresh, throwaway data directory for the e2e run.
import { rmSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const data = join(root, 'e2e', '.data');
rmSync(data, { recursive: true, force: true });
mkdirSync(data, { recursive: true });
process.env.DATA_DIR = data;
process.env.STATIC_DIR = join(root, 'apps', 'web', 'dist');
await import(join(root, 'apps', 'server', 'dist', 'server.mjs'));
