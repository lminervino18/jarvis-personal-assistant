export const sql = /* sql */ `
CREATE TABLE leads_next (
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
  status TEXT NOT NULL CHECK (status IN ('new', 'proposed', 'sent', 'meeting', 'building', 'delivered', 'paid', 'lost', 'skipped')),
  amount_usd INTEGER,
  meeting_event_id TEXT,
  paid_at TEXT,
  found_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO leads_next (id, source, kind, dedupe_key, url, title, summary, details, budget, language, score, reason, proposal, status, found_at, updated_at)
  SELECT id, source, kind, dedupe_key, url, title, summary, details, budget, language, score, reason, proposal, status, found_at, updated_at FROM leads;
DROP TABLE leads;
ALTER TABLE leads_next RENAME TO leads;
CREATE INDEX leads_status ON leads(status, found_at);
`;
