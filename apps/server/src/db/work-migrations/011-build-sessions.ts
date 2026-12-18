export const sql = /* sql */ `
CREATE TABLE build_sessions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  project TEXT NOT NULL DEFAULT 'jarvis',
  worktree TEXT,
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'queued', 'thinking', 'working', 'asking', 'waiting', 'error')),
  activity TEXT,
  todos_json TEXT,
  error TEXT,
  sdk_session_id TEXT,
  base_commit TEXT,
  reset_needed INTEGER NOT NULL DEFAULT 0,
  resume_at TEXT,
  stop_requested INTEGER NOT NULL DEFAULT 0,
  work INTEGER NOT NULL DEFAULT 0,
  ship_task_id TEXT,
  reported_task_id TEXT,
  failed_ships INTEGER NOT NULL DEFAULT 0,
  publish_waiting INTEGER NOT NULL DEFAULT 0,
  turn_started_at TEXT,
  heartbeat_at TEXT,
  viewed_at TEXT,
  rev INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);
CREATE INDEX build_sessions_active ON build_sessions(archived_at, updated_at);
CREATE INDEX build_sessions_rev ON build_sessions(rev);

INSERT INTO build_sessions (id, name, project, status, todos_json, sdk_session_id, base_commit, reset_needed, resume_at, ship_task_id, reported_task_id, failed_ships, rev, created_at, updated_at)
SELECT 'main', 'Construir', 'jarvis', status, todos_json, session_id, base_commit, reset_needed, resume_at, ship_task_id, reported_task_id, failed_ships,
  (SELECT COALESCE(MAX(rev), 0) + 1 FROM build_messages),
  COALESCE((SELECT MIN(created_at) FROM build_messages), updated_at), updated_at
FROM build_state WHERE id = 1;

INSERT INTO build_sessions (id, name, project, rev, created_at, updated_at)
SELECT 'main', 'Construir', 'jarvis', MAX(rev) + 1, MIN(created_at), MAX(created_at) FROM build_messages
WHERE NOT EXISTS (SELECT 1 FROM build_sessions)
HAVING COUNT(*) > 0;

CREATE TABLE build_messages_next (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL DEFAULT 'main',
  role TEXT NOT NULL CHECK (role IN ('owner', 'assistant', 'system', 'tool')),
  text TEXT NOT NULL,
  handled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  files_json TEXT,
  options_json TEXT,
  rev INTEGER NOT NULL DEFAULT 0,
  tool_json TEXT
);
INSERT INTO build_messages_next (id, session_id, role, text, handled, created_at, files_json, options_json, rev)
SELECT id, 'main', role, text, handled, created_at, files_json, options_json, rev FROM build_messages;
DROP TABLE build_messages;
ALTER TABLE build_messages_next RENAME TO build_messages;
CREATE INDEX build_messages_pending ON build_messages(session_id, handled, id);
CREATE INDEX build_messages_session ON build_messages(session_id, id);
CREATE INDEX build_messages_rev ON build_messages(rev);

CREATE TABLE build_notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('done', 'question', 'published', 'error')),
  created_at TEXT NOT NULL
);
`;
