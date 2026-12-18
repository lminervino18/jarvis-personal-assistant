export const sql = /* sql */ `
ALTER TABLE pending_ai_turns ADD COLUMN phone_share_text TEXT;
ALTER TABLE pending_ai_turns ADD COLUMN third_party INTEGER NOT NULL DEFAULT 1;
`;
