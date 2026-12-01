export const sql = /* sql */ `
ALTER TABLE turns ADD COLUMN endpoint_reason TEXT;
ALTER TABLE turns ADD COLUMN endpoint_ms INTEGER;
ALTER TABLE turns ADD COLUMN ack_ms INTEGER;
ALTER TABLE turns ADD COLUMN cancel_reason TEXT;
ALTER TABLE turns ADD COLUMN heard_ms INTEGER;
`;
