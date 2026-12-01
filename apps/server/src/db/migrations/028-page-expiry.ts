export const sql = /* sql */ `
ALTER TABLE pages ADD COLUMN expires_at TEXT;
UPDATE pages SET expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+7 days');
`;
