export const sql = /* sql */ `
ALTER TABLE calendar_events ADD COLUMN google_event_id TEXT;
ALTER TABLE calendar_events ADD COLUMN google_synced_at TEXT;
CREATE UNIQUE INDEX calendar_events_google ON calendar_events(google_event_id) WHERE google_event_id IS NOT NULL;
`;
