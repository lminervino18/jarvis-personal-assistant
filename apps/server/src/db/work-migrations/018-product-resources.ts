export const sql = /* sql */ `
CREATE TABLE product_resources (
  name TEXT PRIMARY KEY,
  state_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;
