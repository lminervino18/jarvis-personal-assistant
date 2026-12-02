export const sql = /* sql */ `
ALTER TABLE wa_studies ADD COLUMN since_utc TEXT;
ALTER TABLE wa_studies ADD COLUMN until_utc TEXT;
`;
