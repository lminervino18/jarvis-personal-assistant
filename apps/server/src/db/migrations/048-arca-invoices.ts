export const sql = /* sql */ `
CREATE TABLE arca_store (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE arca_locks (
  key TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE invoice_drafts (
  id TEXT PRIMARY KEY,
  environment TEXT NOT NULL CHECK (environment IN ('test', 'production')),
  data_json TEXT NOT NULL,
  hash TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft', 'previewed', 'issuing', 'authorized', 'rejected', 'indeterminate', 'conflict')),
  point_of_sale INTEGER,
  number INTEGER,
  cae TEXT,
  voucher_json TEXT,
  message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX invoice_drafts_voucher ON invoice_drafts (environment, point_of_sale, number) WHERE status = 'authorized';
CREATE INDEX invoice_drafts_status ON invoice_drafts (status, updated_at);
`;
