export const sql = /* sql */ `
CREATE TABLE share_requests (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  action TEXT NOT NULL,
  payload TEXT NOT NULL,
  conversation_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'pending', 'running', 'done', 'failed')),
  turn_id TEXT,
  job_id TEXT,
  result TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX share_requests_state ON share_requests (state, created_at);
`;
