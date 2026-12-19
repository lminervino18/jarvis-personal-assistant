export const sql = /* sql */ `
ALTER TABLE build_messages ADD COLUMN multiple INTEGER NOT NULL DEFAULT 0;

CREATE TABLE build_session_repos (
  session_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('requested', 'ready', 'failed')),
  full_name TEXT,
  project TEXT,
  base TEXT,
  error TEXT,
  worktree TEXT,
  base_commit TEXT,
  requested_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (session_id, repo)
);
CREATE INDEX build_session_repos_requested ON build_session_repos(requested_at) WHERE status = 'requested';
`;
