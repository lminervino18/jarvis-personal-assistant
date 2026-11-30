export const sql = /* sql */ `
CREATE TABLE apps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  secret TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('queued', 'building', 'built', 'deploying', 'live', 'failed', 'stopping', 'stopped')),
  request TEXT NOT NULL,
  pending TEXT,
  working TEXT,
  session_id TEXT,
  activity TEXT,
  todos_json TEXT,
  summary TEXT,
  links_json TEXT,
  error TEXT,
  version INTEGER NOT NULL DEFAULT 0,
  deploy_request_id TEXT,
  stop_request_id TEXT,
  archive TEXT,
  resume_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  live_at TEXT,
  stopped_at TEXT
);
CREATE INDEX apps_status ON apps(status, id);
`;
