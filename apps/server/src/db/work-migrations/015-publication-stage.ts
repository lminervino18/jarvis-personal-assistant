export const sql = /* sql */ `
ALTER TABLE task_publications ADD COLUMN stage TEXT CHECK (stage IN ('preview', 'production'));
ALTER TABLE task_publications ADD COLUMN repo TEXT;
ALTER TABLE task_publications ADD COLUMN deployment TEXT;
`;
