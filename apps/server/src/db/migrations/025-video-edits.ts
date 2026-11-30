export const sql = /* sql */ `
CREATE TABLE video_edits (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  instructions TEXT NOT NULL,
  sources_json TEXT NOT NULL,
  current_version INTEGER NOT NULL DEFAULT 1,
  transfer_id TEXT,
  transfer_version INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE video_edit_versions (
  edit_id TEXT NOT NULL REFERENCES video_edits(id),
  version INTEGER NOT NULL,
  changes TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'analyze', 'plan', 'prepare', 'render', 'verify', 'ready', 'failed', 'cancelled')),
  progress REAL NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  plan_json TEXT,
  result_json TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (edit_id, version)
);
CREATE INDEX video_edit_versions_status ON video_edit_versions (status, created_at);
`;
