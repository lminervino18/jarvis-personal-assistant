# Apps

The owner asks JARVIS in the chat for any web app: a live game with several phones, a gallery that takes uploads, a tool that keeps data, anything that needs a server, multimedia or real time. A Claude Code session builds it with a developer's freedom, an independent reviewer checks it, and it publishes by itself as an isolated container on the same VPS under a secret link. Apps are disposable: when the owner is done, taking one down archives its code and data as a memory.

Status: *implemented*, *tested with fixtures* (store, service, spool, host with a fake Docker, builder with a scripted session) and *validated with real service* (2026-11-30). A test app (a like button with live updates by SSE and data in `DATA_DIR`) was built by the runner in about a minute, published and served over HTTPS under its secret path. Its data survived a container restart. The owner got the chat message and push. It was then taken down: container removed, link answering 502, archive with code and data. The chat tools themselves are covered by unit tests; the test app was queued directly in `work.db`.

## Owner decisions (2026-11-30)

- Same VPS as JARVIS, one isolated container per app; at most `APPS_MAX_ACTIVE` (default 4) apps that are not taken down.
- The builder gets only the files the owner attaches to that app (chat, WhatsApp, Transferencias), never the personal database, mail or chats on its own.
- Publication is automatic after the reviewer, like Construir.
- Private links: the URL carries a 24-character secret; apps can add their own role links.

## Flow

```
owner: "armame una web para el cumple con estas fotos"
  → app_create (server): row in work.db, copies the attached files to /work/apps/<id>/input
  → agent runner, AppBuilder: Claude Code in /work/apps/<id> (input/, app/), steps tool, reviewer subagent
      → publicar_app: checks the contract (server.mjs, no native modules, ≤ 1 GB) → status built
  → server, AppService.sync: tars app/ into /publish/apps/requests/<id>.tar.gz + HMAC-signed request → deploying
  → host, jarvis-apps.path → apps-host-main (user deploy): verifies signature and sha256, unpacks to
      /srv/jarvis-apps/<id>/app, docker run app-<secret> on jarvis_apps, health check from inside
  → server reads the result → live → chat message with the link and role links, plus a push
owner: "cambiale…" → app_update → the same session resumes, republishes on the same link, data kept
owner: "ya pasó, bajala" → app_stop → host removes the container and archives app (without node_modules) and data
```

Statuses: `queued → building → built → deploying → live`, plus `failed`, `stopping` and `stopped`. Changes asked while an app is building or deploying wait until the current version is live.

## Pieces

| Piece | Code | Notes |
| --- | --- | --- |
| Store | `apps/server/src/apps/app-store.ts`, work migration 007 | Shared by the server and the runner through `work.db`. `claim` moves the pending instructions to `working`, so a restart puts them back. |
| Builder | `apps/app-builder.ts`, `apps/app-prompt.ts` | One app at a time. Executor and reviewer models from the runner's config. Waits for the plan's reset on a usage limit; three crashes in a row mark the app failed. |
| Server side | `apps/app-service.ts` | Copies files, ships built apps, follows results, notifies through the outbox. Never builds or runs anything. |
| Spool | `apps/app-spool.ts` | `/srv/jarvis-publish/apps/{requests,results,done,archive}`, signed with `PUBLISH_SIGNING_KEY`. |
| Host | `apps/app-host.ts`, `apps-host-main.ts`, units in `infra/agents/install-host-runner.sh` | The only code that runs Docker for apps. Refuses unsigned requests and tarballs whose hash differs. |
| Tools | `tools/app-tools.ts` | `app_create`, `app_update`, `app_stop` are state-changing; `app_list` is third-party content (summaries derive from attached files). They show the app card. |
| Card | `apps/app-routes.ts`, `apps/web/src/cards/AppCard.tsx` | The chat polls `GET /api/apps/:id` (owner only) every 4 s while the app is built, published or taken down: steps, current activity, then «Abrir» and the role links. The live and take-down notices carry the same card, which moves down to them. |
| Routing | `infra/caddy/Caddyfile` | `@app path_regexp ^/a/([a-z0-9]{24})` → `app-{re.app.1}:8080`. Caddy joins `jarvis_apps`; access logs drop the secret. |

## App contract

- `app/server.mjs`, run with `node server.mjs` in `node:24-trixie-slim`.
- Listens on `PORT` (8080) and serves everything under `BASE_PATH` (`/a/<secret>`), redirecting the bare prefix to `BASE_PATH/`.
- Read-only filesystem except `DATA_DIR` (`/data`, persistent and archived) and `/tmp` (64 MB).
- 256 MB of memory, half a CPU, 128 processes, no capabilities, `no-new-privileges`, outgoing internet allowed.
- JavaScript-only dependencies (installed with `pnpm install --config.node-linker=hoisted`, shipped with `node_modules`); `node:sqlite` for databases. No ffmpeg or other programs at run time: media is processed while building.

## Security

- Apps never join JARVIS's networks; only Caddy is on both. They cannot reach the database, the volumes or the secrets.
- The builder runs like Construir: full permissions inside the runner's unit (`/srv/jarvis/work` writable, no Docker, no secrets but its own token). It can read other apps' folders in `/srv/jarvis/work`.
- Code an app runs is generated by a model from the owner's request and files. A prompt injection in an attached file would run with the app's own limits, not JARVIS's.
- A secret in a URL is shared with whoever gets the link. Taking the app down kills the link, and an app goes away on its own 7 days after its last published version unless the owner keeps it in Publicaciones, which also deletes apps for good, without an archive (`docs/publications.md`).
- Caddy's access and default logs drop the secret (path, `Location` header). One residual: when an app's container is missing (taken down, restarting or never existed), Caddy's error log keeps the failed lookup of `app-<secret>` in its message, which no log filter can reach. Those logs stay on the VPS.

## Operating

- Live apps: `docker ps --filter label=jarvis.app`. Logs: `docker logs app-<secret>`.
- Archives: `/srv/jarvis-publish/apps/archive/app-<id>-<date>-<request>.tar.gz`, a few KB to a few MB each (code without `node_modules`, plus data). The backup job mounts the folder read-only at `/app-archives` and adds it to every restic snapshot, so an archive survives the VPS. To get one back: `docker compose run --rm backup restic restore latest --include /app-archives --target /cache/restored`.
- The network `jarvis_apps` is created by `deploy.sh` before `docker compose up` and is declared external in the compose file.
- `APPS_MAX_ACTIVE` (server), `APPS_IMAGE`, `APPS_MEMORY`, `APPS_CPUS` (host service, through `/etc/jarvis/publisher.env`).

## Not yet

- Apps cannot be restored from their archive; the archive is a memory, not a backup to run again.
- The owner chose not to have screenshots in the archive or a tool to browse archived apps (2026-11-30).
