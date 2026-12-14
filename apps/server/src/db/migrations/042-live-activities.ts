export const sql = /* sql */ `
CREATE TABLE live_activities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('build')),
  token TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
  created_at TEXT NOT NULL,
  worked INTEGER NOT NULL DEFAULT 0,
  sent_state TEXT,
  sent_at TEXT,
  ended_at TEXT
);
CREATE INDEX live_activities_open ON live_activities (ended_at);
`;
