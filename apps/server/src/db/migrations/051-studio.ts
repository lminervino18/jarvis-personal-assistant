export const sql = /* sql */ `
CREATE TABLE studios (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  current_version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE studio_versions (
  studio_id TEXT NOT NULL REFERENCES studios(id),
  version INTEGER NOT NULL,
  request_json TEXT NOT NULL,
  instruction TEXT,
  parent_version INTEGER,
  keep_json TEXT,
  review INTEGER NOT NULL DEFAULT 0,
  plan_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'planning', 'draft', 'voice', 'render', 'mix', 'verify', 'ready', 'failed', 'cancelled')),
  stage TEXT NOT NULL DEFAULT '',
  progress REAL NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  scenes_json TEXT NOT NULL DEFAULT '[]',
  duration_ms INTEGER,
  files_json TEXT NOT NULL DEFAULT '{}',
  qa_json TEXT,
  usage_json TEXT,
  notes_json TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (studio_id, version)
);

CREATE INDEX studio_versions_status ON studio_versions(status, updated_at);

CREATE TABLE studio_brand (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  brand_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;
