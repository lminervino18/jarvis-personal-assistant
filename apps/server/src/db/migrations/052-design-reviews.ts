export const sql = /* sql */ `
CREATE TABLE design_reviews (
  id TEXT PRIMARY KEY,
  html TEXT NOT NULL,
  viewports_json TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('scroll', 'slides')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
  result_json TEXT,
  error TEXT,
  lease_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX design_reviews_status ON design_reviews(status, created_at);
`;
