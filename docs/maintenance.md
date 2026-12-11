# Storage and the daily cleanup

Status: *implemented*, *tested with fixtures* (`apps/server/src/maintenance`), *validated with real service* after the first runs on the server (see the end of this page).

## Audit (2026-12-01)

Root filesystem: 94 GB, 42 GB used (47 %), inodes at 4 %. No deleted files held open. Time zone of the server and of the services: America/Argentina/Buenos_Aires.

| What | Size | Kind |
|---|---|---|
| Docker images and build cache (`/var/lib/containerd`) | 20.5 GB | 3 tags of 5 images that share layers (current, previous, and the one the WhatsApp bridge still runs). Build cache private part 9.9 GB, already capped at 10 GB by `deploy.sh` |
| Agent task workspaces (`/srv/jarvis/work/tasks`) | 4.4 GB | 14 tasks. 4.2 GB belong to tasks 7, 8 and 9, still waiting for the owner since 2026-11-28 (active, protected) |
| Construir's checkout (`/srv/jarvis/work/build`) | 1.5 GB | Active, protected |
| Agent runner install (`/opt/jarvis-agents` and `.old`) | 2 × 0.84 GB | The installer keeps one previous copy and replaces it each deploy |
| pnpm store of the agents (`/var/lib/jarvis-agents/.local/share/pnpm`) | 1.1 GB | Cache that makes task setup fast |
| JARVIS data (`jarvis-data` volume) | 0.74 GB | Database 64 MB, attachments 221 MB, video edits 327 MB, voice-note TTS cache 44 MB, transfers 15 MB, the rest small |
| systemd journal | 139 MB | journald's default cap (10 % of the disk) |
| Container logs | < 10 MB | `json-file`, 10 MB × 5 per container (compose) |

What can be recovered on a normal day is small (old task workspaces, failed or replaced edit versions, the build cache down to 8 GB). The space is mostly what the system needs to run and deploy fast. The biggest single item, 4.2 GB, is three tasks waiting for the owner: archiving them frees it three days later.

## Classes

- **Protected, never touched:**
  - the databases and their `-wal`/`-shm` files, and the `pre-restore` copies;
  - attachments, memory, the voiceprint, the welcome assets and the Claude session folder;
  - narrated videos, credentials and configuration;
  - active tasks and edits, Construir's checkout;
  - the current and previous deploys;
  - the backups (restic off site, run by the backup sidecar at 03:30 with its own 30-day retention).
- **Temporary and regenerable:**
  - workspaces of tasks that ended;
  - failed or replaced edit versions;
  - render leftovers;
  - answers of server operations.
- **Caches:**
  - text-to-speech caches, capped by size, never cleared daily because they save time and voice credits;
  - the Docker build cache;
  - the pnpm store.
- **Logs:** bounded where they are produced (compose `json-file`, journald).
- **Obsolete deploys:** images other than the running, previous and in-use ones; publish spool files.
- **Unknown:** folders a rule cannot tie to a task or an edit are listed in the run summary and never deleted.

## Retention

| Category | Rule | Why |
|---|---|---|
| Workspaces of accepted or cancelled tasks | 3 days | The result and the report live in `work.db`; the workspace is a repo copy with dependencies (up to 1.4 GB) |
| Workspaces of failed tasks | 7 days | Room to look at what failed |
| Failed, cancelled or replaced edit versions | 7 days | The newest ready version stays; earlier ones are rarely asked for again |
| Render leftovers (`tmp`, `render.mov`, `mix.wav`) of finished versions | 1 day | The pipeline removes them unless it crashed |
| Whole video edits with no activity | 30 days | Copies, analysis and finished files; the chat card stays but «Descargar» answers that the file is gone |
| Text-to-speech caches | 500 MB each, oldest first | They make repeated phrases instant and free |
| Server operation answers | 2 days | Construir reads them within seconds |
| Docker images | current, previous and in use | Rollback needs the previous tag |
| Docker build cache | 8 GB | Since 2026-12-11 images come from CI and `deploy.sh` drops the cache; it only grows when a deploy had to build here |
| Publish spool `done/` and `results/` | 30 days | The record of every publication is in `work.db` |
| Transfers | 24 hours, by the transfers service itself | Already expires on its own |
| Pages, apps and download links on the public domain | 7 days after their last change, unless kept, by the server (`docs/publications.md`) | The owner sees and keeps them in Creaciones and gets a warning the day before |
| Backups | untouched | restic keeps 30 days; the cleanup never makes or removes backups |

Every value is an environment variable of the worker (`MAINTENANCE_TASK_DONE_DAYS`, `MAINTENANCE_TASK_FAILED_DAYS`, `MAINTENANCE_EDIT_VERSION_DAYS`, `MAINTENANCE_EDIT_IDLE_DAYS`, `MAINTENANCE_TTS_CACHE_MB`, `MAINTENANCE_OPS_RESULT_DAYS`, `MAINTENANCE_BUILD_CACHE_GB`, `MAINTENANCE_SPOOL_DAYS`, `MAINTENANCE_HOUR`). `MAINTENANCE_ENABLED=false` stops the daily run; requested runs still work.

## How it runs

- **Where.** The worker container runs it every day at 05:00 Buenos Aires time, after the 03:30 backup. That is the same process that sends reminders: 0.5 CPU, apart from the voice server, so a call is not slowed.
- **If the worker was down at 05:00.** It runs when the worker comes back, up to 08:00.
- **Host step.** The Docker and publish-spool part goes to the host through Construir's operations spool (action `limpieza`). The publisher runs it as the deploy user at low CPU and IO priority, between publications.
- **The rules.** Each kind of artifact is a `RetentionRule` (`apps/server/src/maintenance/retention.ts`): its folder, its owner, and how to tell an expired item from a live one. A new kind of generated file adds a rule instead of a cleanup of its own.
- **Checks on every candidate:**
  - its status is checked again right before deleting it;
  - its path must resolve strictly inside the rule's folder;
  - symbolic links, empty paths and the root are refused.
- **Pace and limits.** Deletions go in batches of 20 with a pause. A run stops after 15 minutes and leaves the rest for the next day. A failed item never stops the others.
- **Concurrency.** Only one run at a time. A run cut by a restart is marked failed when the worker starts again. Running it twice deletes nothing new.
- **Record.** `maintenance_runs` keeps the last 60 runs: each item, its reason and its bytes, the unknown folders, the errors, the disk before and after, and the host's answer.
- **Alerts.**
  - Two scheduled runs in a row that did not finish cleanly send one push and one chat message.
  - The disk at 80 % or more alerts once a day (`DiskWatch`).
  - A normal day is silent.

## Running it by hand

A dry run lists everything without deleting:

```sh
docker exec jarvis-server-1 node -e "const D=require('better-sqlite3');const db=new D('/data/jarvis.db');db.prepare(\"INSERT INTO maintenance_runs (trigger, mode, local_date, status, requested_at) VALUES ('manual','dry-run',date('now'),'requested',?)\").run(new Date().toISOString())"
```

Use `'run'` instead of `'dry-run'` for a real run. The worker picks it up within seconds; read the result in `maintenance_runs` or with Construir (`servidor` → `estado`).

## Reverting

- **Turn it off.** Set `MAINTENANCE_ENABLED=false` in `/etc/jarvis/jarvis.env` and restart the worker.
- **Change a value.** Use the variables above.
- **Remove it entirely.** Revert the commits; `maintenance_runs` can stay.
- **Anything already deleted** was regenerable by definition. Task workspaces are rebuilt only for new tasks.
