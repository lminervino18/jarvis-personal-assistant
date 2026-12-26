export const sql = /* sql */ `
ALTER TABLE tasks ADD COLUMN owner_notes_json TEXT NOT NULL DEFAULT '[]';
`;
