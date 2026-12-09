export const sql = /* sql */ `
ALTER TABLE leads ADD COLUMN contact_email TEXT;
ALTER TABLE leads ADD COLUMN emailed_at TEXT;
ALTER TABLE leads ADD COLUMN replied_at TEXT;
DELETE FROM lead_inputs_seen WHERE key LIKE 'hn:%';
DELETE FROM leads WHERE source = 'hn' AND status IN ('new', 'skipped');
`;
