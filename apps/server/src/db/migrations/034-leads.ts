export const sql = /* sql */ `
CREATE TABLE leads (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('job', 'invitation', 'message')),
  dedupe_key TEXT NOT NULL UNIQUE,
  url TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  details TEXT NOT NULL,
  budget TEXT,
  language TEXT NOT NULL CHECK (language IN ('en', 'es')),
  score INTEGER NOT NULL,
  reason TEXT NOT NULL,
  proposal TEXT,
  status TEXT NOT NULL CHECK (status IN ('new', 'proposed', 'skipped')),
  found_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX leads_status ON leads(status, found_at);

CREATE TABLE lead_inputs_seen (
  key TEXT PRIMARY KEY,
  seen_at TEXT NOT NULL
);

CREATE TABLE lead_digests (
  day TEXT PRIMARY KEY,
  sent_at TEXT NOT NULL,
  proposals INTEGER NOT NULL
);
`;
