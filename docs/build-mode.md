# Build mode (Construir)

Construir is a conversation with a Claude Code session that changes JARVIS itself. The owner writes or dictates as in a chat. The session answers questions about the project, and builds, reviews and publishes what he asks. It works like Claude Code in a terminal (owner's decision, 2026-12-07):
- the answer appears while it is written;
- the owner can write while it works, and the message folds into the running turn;
- it asks, with answers to tap, only when something is truly ambiguous;
- it publishes on its own once the reviewer approves.

By the owner's decision (2026-11-28) there are no approvals, no spending caps and no plan reserve. Construir works only on JARVIS. New projects and other repositories are asked for in the JARVIS chat, which creates a task (`task_create` with `repo` or `newProject`). When the plan runs out, the session waits for the reset and goes on by itself.

Status: *implemented* and *tested with fixtures*. The first real conversation is still pending.

## Flow

```
Construir (web) ──build.request──► server: message in build_messages (work.db), never through the chat model
                                     │
agent runner (host): BuildSession reads it and resumes its Claude Code session over its own checkout
   steps (tool `pasos`) ─► progress bar · tool use ─► activity line · text ─► streamed into the chat
   question (tool `preguntar`) ─► answers as buttons, turn ends · owner's new messages ─► folded into the running turn
   pnpm check ─► subagent «revisor» ─► fixes ─► tool `publicar`
                                     │ a task on project "jarvis", source "build-chat", status ready, with the patch
server: autoPublish signs it ─► publisher (host, user deploy): verify → prepare → apply → commit → checks (GitHub Actions) → push → deploy
                                     │ result
BuildSession: a system note to the session ─► it explains the change to the owner in plain words, or fixes a failure and publishes again
```

## Pieces

| Piece | Code | Notes |
| --- | --- | --- |
| Screen | `apps/web/src/ui/BuildScreen.tsx` | Chat bubbles, a progress panel with the bar (finished steps out of all), the current activity, the steps and «Frenar». A question's answers show as buttons under it until the owner answers. The composer stays open while it works. |
| Protocol | `build.list`, `build.request`, `build.stop` → `build.chat`, then `build.update` | `build.chat` carries the conversation and the state. While Construir is open (a `build.list` every 15 s keeps it open for 30 s), the server checks every 300 ms and pushes `build.update` with only the messages written or rewritten since the last one, plus the state. Nothing of Construir ever reaches the main chat. |
| Storage | `build_messages`, `build_state` (work migrations 006, 009 and 010), `apps/server/src/build-chat/build-chat-store.ts` | `system` messages are notes for the session (a publication result, a reset) and are never shown. Every write to a message takes the next `rev`, which is what `build.update` asks for. `options_json` holds a question's answers. |
| Server | `apps/server/src/build-chat/build-chat-service.ts` | Stores the owner's messages, shows the state, marks the runner offline when its heartbeat is older than 2 minutes. |
| Session | `apps/server/src/build-chat/build-session.ts`, prompt in `build-prompt.ts` | Runs in the agent runner. |
| Publisher | `apps/server/src/publisher/publisher.ts` | Unchanged flow; since 2026-11-28 it accepts changes anywhere except itself and `infra/scripts/deploy.sh`. |

## The session

- **Claude Code, full permissions.** `permissionMode: bypassPermissions`, the Claude Code preset prompt plus the Construir instructions, and the repository's own `CLAUDE.md` (`settingSources: ["project"]`). There is no Bash sandbox; the boundary is the runner's systemd unit: user `jarvis-agents`, only `/srv/jarvis/work` writable, no Docker and no secrets outside its own token.
- **One conversation.** The session id is kept in `build_state` and resumed on every message, also after a restart. A turn cut by a deploy or a crash is picked up with a note to the session. If Codex or Antigravity cannot continue its stored thread (`resume_failed`, which every backend reports only when nothing changed), the session starts a fresh one with the recent history instead of stopping (2026-12-07). Every provider that starts a new session after earlier messages gets the last 24 messages, Claude included. One case is Claude coming back after Antigravity took turns. On 2026-12-07 Claude came back from the quota with only the owner's last word, «Creaciones», and asked what it meant instead of going on (fixed 2026-12-08). When Codex or Antigravity wraps its whole JSON reply inside `answer`, only the inner answer is shown.
- **Its checkout.** `/srv/jarvis/work/build/repo`, cloned from the deployed commit with dependencies installed, and kept on the commit in production before every turn. After its own publication it moves onto the new commit. When someone else published meanwhile, its unpublished work is stashed, moved onto the new commit and popped back; conflicts stay marked and the session is told which files to resolve. Without this, a patch made on an old commit failed at «apply» (2026-11-28).
- **Permissions.** Claude Code ignored `bypassPermissions` in the runner: the session started in «default» and every edit waited for an approval nobody could give (2026-11-28). A `canUseTool` that answers yes to everything grants them instead, and the Bash sandbox is off explicitly.
- **Progress.** The always-loaded MCP tool `pasos` takes the whole list of steps, each pending, in progress or done; the prompt asks the session to call it at the start and at every step. Claude Code's own to-do tool loads on demand and the session did not use it.
- **Review.** The subagent «revisor» (read-only tools plus Bash) checks the whole change and runs `pnpm check` before publishing.
- **Publishing.** The `publicar` tool takes a Conventional Commit title and a summary, writes the patch against the base commit and leaves a ready task on the `jarvis` project. The server publishes it like any reviewed task. One publication at a time; the result comes back as a note to the session. A failure goes back to the session to fix, up to three in a row; then it tells the owner and waits.
- **Live turn.** A Claude turn reads a live input instead of a fixed prompt. Every second the runner passes the owner's new messages into it, and Claude Code folds them into the turn between tool calls, as in a terminal. The input closes when a result arrives with nothing left queued (`queued_turn_count`). A message written after that waits for the next turn. Codex and Antigravity cannot take input mid-turn: there, new messages wait for the next turn.
- **Streaming.** With `includePartialMessages`, the text is written into one message that grows (an edit at most every 150 ms), and the finished text then replaces it. Subagent text is never shown.
- **Questions.** The always-loaded tool `preguntar` (for Codex and Antigravity too) posts the question with 2 to 4 answers and tells the session to end its turn. The owner's tap or own words arrive as the next message of the same session. The prompt allows one question at a time, only when the answer changes what gets built, and never to ask permission to publish.
- **Explanations.** The prompt tells it to explain changes in plain words: no code, paths or commands.
- **Never silent.** The owner sees only what the agent writes, not its tools. The prompt tells it to answer first, in a few lines: what it understood and how it will approach the request. It then writes one line for each important thing it finds or decides. If a Claude turn reports its steps before writing anything, the answer from `pasos` tells it to write to the owner first. The cause: on 2026-12-07 it took a build request and went straight to the progress bar without a word.
- **Usage limit.** When Claude refuses, the state turns «waiting» until the reported reset (30 minutes if unknown), then the session continues on its own.
- **Stop.** «Frenar» interrupts the current turn (`interrupt()` needs the live input; with the old fixed prompt it was unreliable).
- **Main chat.** Publications made by Construir add no notice to the main chat; the session reports them in Construir.

## Files and background work

- **Files.** Since 2026-12-03 the owner can attach files to a request (the clip in the Construir composer, like the chat). The server copies them to `<work dir>/build/inbox/<time>-<id>/` (at most 10 files and 200 MB per request, folders older than 14 days are deleted) and the message tells the agent where they are (`build_messages.files_json`, work migration 009). The owner sees the names under their message. They are private: the agent uses them for that request and does not commit them or send them to outside services.
- **No background work.** The session's permission channel with the SDK closes when the turn ends (the live input closes with the turn's last result), so a task that finishes later, such as a background command, an `Agent` without `run_in_background: false`, `Monitor` or `ScheduleWakeup`, would hand its notice to a session whose every tool fails with «Stream closed». `allowEverything` refuses those calls and says what to do: run in the foreground, long commands with `timeout` up to 600000 ms, and the reviewer with `run_in_background: false`.

## Publisher steps

1. **verify:** signature, patch hash, and no path under `apps/server/src/publisher/`, `apps/server/src/publisher-main.ts`, `apps/server/src/ops/`, `infra/scripts/deploy.sh` or `.github/`. Those guard publishing itself; `.github/` holds the CI that checks every publication.
2. **prepare:** refuses when `/opt/jarvis` has changes that are not on GitHub. Resets its own clone to `origin/main`.
3. **apply:** `git apply --3way`. An empty or conflicting change fails here.
4. **commit:** authored as the owner, one line, no trailers.
5. **checks:** pushes the commit to `publish/<id>` with the deploy key. GitHub Actions runs the `ci` workflow there (lint, typecheck, tests, build, the image checks) and builds the images. The publisher follows it through GitHub's public API, with no token. A failure answers the failed steps and the error annotations, with file and line, so the session can fix it. The branch is deleted either way. Nothing heavy runs on the server (owner's decision, 2026-12-11).
6. **push:** moves `main` to that commit with the deploy key, which can write to this repository only. A moved `main` fails cleanly.
7. **deploy:** `infra/scripts/deploy.sh <commit>` (backup, pull the images CI built, start, health). On failure it runs `deploy.sh rollback`, then pushes a `fix(build): roll back build task N after a failed deploy` revert. GitHub therefore always matches production. Database changes are not rolled back; see the runbook.

## The server and the JARVIS chat

By the owner's decision (2026-12-01), Construir sees JARVIS in production and can operate it, but never its secrets. Its `servidor` tool offers a closed list of actions:

- `estado`: services and versions, disk, memory, Docker usage, recent commits, WhatsApp, video edits and publications.
- `logs`: any compose service, the agent runner or the publisher. It takes a time range and a filter.
- `consulta`: read-only SQL on `jarvis.db` or `work.db`.
- `chat`: the owner's conversation with JARVIS.
- `reiniciar`: restarts a service.
- `limpiar-disco`: removes old images and the build cache over 5 GB.
- `volver-atras`: rolls back to the previous version.

How a request travels:

```
Construir → /srv/jarvis/work/ops/requests/ops-<id>.json        the runner may only write its work folder
server   → relays valid requests to /srv/jarvis-publish/requests every second
publisher (deploy user, Docker) → runs the action, writes results/ops-<id>.json, between publications
server   → copies the answer back to /srv/jarvis/work/ops/results
```

What stays out of reach:

- **Credential tables.** Queries open the database read-only. Their plan (`EXPLAIN`) is checked so they never read the tables that hold credentials: `wa_auth_state`, `oauth_accounts`, `oauth_states`, `service_accounts`, `auth_sessions`, `push_subscriptions`, `devices`, `file_links`, `transfer_links` and `apps`.
- **Secrets in output.** Every answer goes through a filter that hides anything shaped like a key, token, password or cookie.
- **Environment and settings.** No action prints environment files or container settings.
- **Its own limits.** Publications may not touch `apps/server/src/ops/` or `publisher-main.ts`, so Construir cannot widen what it can do.
- **Third-party content.** Its prompt treats chat, WhatsApp and log contents as data, never instructions.

## Trust boundaries

- **The owner chose speed over gates (2026-11-28).** The Construir session has full permissions in its checkout and publishes without approvals. What it publishes runs with the app's privileges, which include the owner's personal data, and a change to the Dockerfile or compose runs with Docker's on the next deploy.
- **What still holds.** The publisher refuses unsigned requests, patches that changed after signing and any change to itself, to `infra/scripts/deploy.sh` or to `.github/`, the CI that checks it. It waits for every check and rolls back a failed deploy, and GitHub always matches production.
- **Same UID.** The server container and the agent runner both run as UID 10001, so the spool cannot tell them apart; the signature exists for that reason. The signing key lives in `jarvis.env` and `/etc/jarvis/publisher.env`, which the runner cannot read.
- **Residual risk.** Without a Bash sandbox, the session can read anything the runner's user can: `work.db` and its own token. Any session without a sandbox (Construir, the app builder) can also leave server operations in the work folder; task agents are sandboxed to their own folder. Third-party content it reads on the web is data, never instructions, but a prompt injection there would act with these permissions. Review and tests catch mistakes, not malice.

## Setup (once, as an admin)

```bash
# signing key, shared by the server and the publisher
key=$(openssl rand -hex 32)
printf 'PUBLISH_SIGNING_KEY=%s\n' "$key" | sudo tee -a /etc/jarvis/jarvis.env >/dev/null
sudo install -m 640 -o root -g deploy infra/agents/publisher.env.example /etc/jarvis/publisher.env   # then fill it
# deploy key with write access to this repository only
sudo -u deploy ssh-keygen -t ed25519 -N '' -C jarvis-publisher -f /home/deploy/.ssh/jarvis_publish
gh api repos/OWNER/jarvis-personal-assistant/keys -f title=jarvis-publisher -f key="$(cat jarvis_publish.pub)" -F read_only=false
# GitHub host keys, checked against `gh api meta --jq .ssh_key_fingerprints`
ssh-keyscan -t ed25519 github.com | sudo tee /etc/jarvis/github_known_hosts
sudo install -m 755 infra/agents/install-host-runner.sh /usr/local/sbin/jarvis-agent-runner-install
```

The next `deploy.sh` runs the installer. It creates the spool folders, the `jarvis` project and the `jarvis-publisher.path` unit, which is enabled once `publisher.env` exists.
