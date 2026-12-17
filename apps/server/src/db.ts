import Database from 'better-sqlite3';
import { join } from 'node:path';

export type DB = Database.Database;

/** Schema migrations, applied in order; the index + 1 is the schema version. Never edit a released one. */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    pepper_version INTEGER NOT NULL,
    totp_secret TEXT,
    totp_enabled INTEGER NOT NULL DEFAULT 0,
    totp_last_counter INTEGER NOT NULL DEFAULT 0,
    is_admin INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE recovery_codes (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    used_at INTEGER,
    PRIMARY KEY (user_id, code_hash)
  );
  CREATE TABLE passkeys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    public_key BLOB NOT NULL,
    counter INTEGER NOT NULL,
    transports TEXT,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );
  CREATE INDEX passkeys_user ON passkeys(user_id);
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,               -- sha256 of the cookie token
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    ip TEXT,
    user_agent TEXT,
    method TEXT NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL UNIQUE,
    note TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    used_at INTEGER,
    revoked INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE login_failures (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    locked_until INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time INTEGER NOT NULL,
    user_id TEXT,
    kind TEXT NOT NULL,
    ip TEXT,
    detail TEXT
  );
  CREATE INDEX audit_time ON audit_log(time);

  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_id TEXT NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );
  CREATE TABLE members (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')),
    added_at INTEGER NOT NULL,
    PRIMARY KEY (project_id, user_id)
  );
  CREATE INDEX members_user ON members(user_id);
  CREATE TABLE folders (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    parent_id TEXT,
    name TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );
  CREATE INDEX folders_project ON folders(project_id);
  CREATE TABLE drawings (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    folder_id TEXT,
    name TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    state BLOB,
    state_upto INTEGER NOT NULL DEFAULT 0,  -- last doc_updates.id folded into state
    edits_since_snapshot INTEGER NOT NULL DEFAULT 0,
    thumb BLOB
  );
  CREATE INDEX drawings_project ON drawings(project_id);
  CREATE TABLE edit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drawing_id TEXT NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    change_id TEXT,
    server_time INTEGER NOT NULL,
    client_time INTEGER,
    offline INTEGER NOT NULL DEFAULT 0,
    tool TEXT NOT NULL,
    layer_id TEXT,
    frame_id TEXT,
    x0 INTEGER, y0 INTEGER, x1 INTEGER, y1 INTEGER,
    pixel_count INTEGER NOT NULL DEFAULT 0,
    structural INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX edit_log_drawing ON edit_log(drawing_id, id);
  CREATE INDEX edit_log_change ON edit_log(drawing_id, user_id, change_id);
  CREATE TABLE doc_updates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drawing_id TEXT NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
    log_id INTEGER REFERENCES edit_log(id) ON DELETE SET NULL,
    server_time INTEGER NOT NULL,
    data BLOB NOT NULL
  );
  CREATE INDEX doc_updates_drawing ON doc_updates(drawing_id, id);
  CREATE TABLE snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drawing_id TEXT NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    label TEXT,
    upto_log_id INTEGER,
    state BLOB NOT NULL
  );
  CREATE INDEX snapshots_drawing ON snapshots(drawing_id, id);
  `,
];

export function openDb(dataDir: string | ':memory:'): DB {
  const db = new Database(dataDir === ':memory:' ? ':memory:' : join(dataDir, 'pixel-painter.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  migrate(db);
  return db;
}

function migrate(db: DB) {
  const version = db.pragma('user_version', { simple: true }) as number;
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[i]);
      db.pragma(`user_version = ${i + 1}`);
    })();
  }
}

export function audit(db: DB, kind: string, userId: string | null, ip: string | null, detail?: Record<string, unknown>) {
  db.prepare('INSERT INTO audit_log (time, user_id, kind, ip, detail) VALUES (?, ?, ?, ?, ?)')
    .run(Date.now(), userId, kind, ip, detail ? JSON.stringify(detail) : null);
}
