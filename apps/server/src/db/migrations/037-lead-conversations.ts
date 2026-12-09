export const sql = /* sql */ `
ALTER TABLE leads ADD COLUMN handled_through TEXT;
ALTER TABLE leads ADD COLUMN auto_replies INTEGER NOT NULL DEFAULT 0;
ALTER TABLE leads ADD COLUMN owner_needed_at TEXT;
`;
