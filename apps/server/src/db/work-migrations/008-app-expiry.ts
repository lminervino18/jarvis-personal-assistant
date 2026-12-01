export const sql = /* sql */ `
ALTER TABLE apps ADD COLUMN expires_at TEXT;
ALTER TABLE apps ADD COLUMN purge INTEGER NOT NULL DEFAULT 0;
UPDATE apps SET expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+7 days') WHERE status NOT IN ('stopping', 'stopped');
`;
