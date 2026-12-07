export const sql = /* sql */ `
ALTER TABLE build_messages ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
ALTER TABLE build_messages ADD COLUMN options_json TEXT;
UPDATE build_messages SET rev = id;
CREATE INDEX build_messages_rev ON build_messages(rev);
`;
