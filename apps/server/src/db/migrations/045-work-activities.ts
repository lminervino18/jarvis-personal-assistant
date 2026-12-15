export const sql = /* sql */ `
CREATE TABLE live_activities_next (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('build', 'work')),
  ref TEXT,
  token TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
  created_at TEXT NOT NULL,
  worked INTEGER NOT NULL DEFAULT 0,
  sent_state TEXT,
  sent_at TEXT,
  ended_at TEXT,
  CHECK ((kind = 'work') = (ref IS NOT NULL))
);
INSERT INTO live_activities_next (id, kind, token, environment, created_at, worked, sent_state, sent_at, ended_at)
  SELECT id, kind, token, environment, created_at, worked, sent_state, sent_at, ended_at FROM live_activities;
DROP TABLE live_activities;
ALTER TABLE live_activities_next RENAME TO live_activities;
CREATE INDEX live_activities_open ON live_activities (ended_at);
`;
