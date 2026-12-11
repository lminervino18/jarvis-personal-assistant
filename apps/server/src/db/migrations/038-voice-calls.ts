export const sql = /* sql */ `
CREATE TABLE voice_calls (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  end_reason TEXT NOT NULL CHECK (end_reason IN ('hangup', 'farewell', 'disconnected')),
  utterances INTEGER NOT NULL,
  turns INTEGER NOT NULL,
  other_voices INTEGER NOT NULL,
  filler INTEGER NOT NULL,
  unverified INTEGER NOT NULL
);
CREATE INDEX voice_calls_started ON voice_calls(started_at);
`;
