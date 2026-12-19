export const sql = /* sql */ `
ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'deliverable' CHECK (kind IN ('deliverable', 'internal'));

UPDATE tasks SET kind = 'internal'
WHERE source IN ('build-chat', 'build') OR project IN ('jarvis', 'facturacion-demo');
`;
