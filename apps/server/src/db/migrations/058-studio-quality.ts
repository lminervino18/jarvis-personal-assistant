export const sql = /* sql */ `
ALTER TABLE studio_versions ADD COLUMN held INTEGER NOT NULL DEFAULT 0;

CREATE TABLE studio_pronunciations (
  client TEXT NOT NULL DEFAULT '',
  word TEXT NOT NULL,
  say TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (client, word)
);
`;
