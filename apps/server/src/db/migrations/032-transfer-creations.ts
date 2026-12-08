export const sql = /* sql */ `
ALTER TABLE transfers ADD COLUMN creation INTEGER NOT NULL DEFAULT 0;
UPDATE transfers SET creation = 1 WHERE origin = 'download' AND sender IN ('Imagen de Jarvis', 'PDF de Jarvis', 'Video de Jarvis', 'Video con IA', 'Editor de video');
`;
