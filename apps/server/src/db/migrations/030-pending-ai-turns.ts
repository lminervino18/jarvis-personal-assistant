export const sql = `
CREATE TABLE pending_ai_turns (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  input_mode TEXT NOT NULL,
  reply_mode TEXT NOT NULL,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  skip_confirmations INTEGER NOT NULL DEFAULT 0,
  delivery_json TEXT,
  created_at TEXT NOT NULL,
  next_attempt_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'blocked')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  last_error TEXT
);
CREATE INDEX pending_ai_turns_due ON pending_ai_turns(status, next_attempt_at);
`;
