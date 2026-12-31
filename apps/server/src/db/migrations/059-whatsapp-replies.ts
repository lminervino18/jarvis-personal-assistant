export const sql = /* sql */ `
ALTER TABLE wa_messages ADD COLUMN quoted_id TEXT;
ALTER TABLE wa_messages ADD COLUMN quoted_text TEXT;
`;
