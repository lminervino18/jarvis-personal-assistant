export const sql = /* sql */ `
CREATE TABLE apns_devices (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
  app_version TEXT,
  created_at TEXT NOT NULL,
  last_success_at TEXT,
  failure_count INTEGER NOT NULL DEFAULT 0
);
`;
