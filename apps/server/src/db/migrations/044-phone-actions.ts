export const sql = /* sql */ `
CREATE TABLE phone_actions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('alarm', 'timer', 'alarm_cancel', 'place_reminder')),
  payload TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'done', 'failed', 'expired', 'cancelled')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  settled_at TEXT,
  result TEXT,
  error TEXT
);
CREATE INDEX phone_actions_state ON phone_actions (state, expires_at);
`;
