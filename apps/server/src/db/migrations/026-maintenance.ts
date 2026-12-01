export const sql = /* sql */ `
CREATE TABLE maintenance_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger TEXT NOT NULL CHECK (trigger IN ('schedule', 'manual')),
  mode TEXT NOT NULL CHECK (mode IN ('dry-run', 'run')),
  local_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('requested', 'running', 'done', 'partial', 'failed')),
  summary_json TEXT,
  error TEXT,
  requested_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX maintenance_runs_date ON maintenance_runs (trigger, local_date);
`;
