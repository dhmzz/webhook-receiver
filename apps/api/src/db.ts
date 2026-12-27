import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export interface SessionRow {
  id: string;
  secret_key: string | null;
  signature_header: string | null;
  signature_algo: 'sha256' | 'sha1';
  created_at: string;
  last_active_at: string;
}

export interface WebhookEventRow {
  id: string;
  session_id: string;
  method: string;
  path: string;
  query_json: string;
  headers_json: string;
  content_type: string | null;
  raw_body: Buffer;
  size_bytes: number;
  signature_valid: number | null;
  source_ip: string | null;
  created_at: string;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  secret_key TEXT,
  signature_header TEXT,
  signature_algo TEXT DEFAULT 'sha256',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_active_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  query_json TEXT NOT NULL,
  headers_json TEXT NOT NULL,
  content_type TEXT,
  raw_body BLOB NOT NULL,
  size_bytes INTEGER NOT NULL,
  signature_valid INTEGER,
  source_ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_events_session_created
  ON webhook_events(session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_events_created_at
  ON webhook_events(created_at);

CREATE INDEX IF NOT EXISTS idx_sessions_last_active
  ON sessions(last_active_at);
`;

export function initDatabase(sqlitePath: string): Database.Database {
  if (sqlitePath !== ':memory:') {
    const dir = path.dirname(path.resolve(sqlitePath));
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(sqlitePath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA_SQL);

  return db;
}
