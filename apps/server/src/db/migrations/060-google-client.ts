export const sql = /* sql */ `
CREATE TABLE service_accounts_next (
  provider TEXT PRIMARY KEY CHECK (provider IN ('github', 'vercel', 'neon', 'r2', 'resend', 'google-client')),
  account TEXT NOT NULL,
  detail TEXT,
  token_ciphertext TEXT NOT NULL,
  connected_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO service_accounts_next SELECT provider, account, detail, token_ciphertext, connected_at, updated_at FROM service_accounts;
DROP TABLE service_accounts;
ALTER TABLE service_accounts_next RENAME TO service_accounts;
`;
