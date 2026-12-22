# Build mode (Construir)

Construir is a direct interface to real Claude Code sessions (Agent SDK) running in the agent runner. The owner writes or dictates as in a chat, and since 2026-12-18 he can keep several sessions open at once, one per tab. Each session answers questions about the project, and builds, reviews and publishes what he asks. It works like Claude Code in a terminal (owner's decision, 2026-12-07):
- the answer appears while it is written, and every action the agent takes shows up live;
- the owner can write while it works, and the message folds into the running turn;
- it asks, with answers to tap, only when something is truly ambiguous;
- it publishes on its own once the reviewer approves.

By the owner's decision (2026-11-28) there are no approvals, no spending caps and no plan reserve. Since 2026-12-19 every new session starts on JARVIS, and from there it can open any of the owner's GitHub repositories with its `repositorio` tool (see «Other repositories»); sessions opened on a repository before that keep working. Projects that do not exist yet are still asked for in the JARVIS chat, which creates a task (`task_create` with `newProject`). When the plan runs out, the session waits for the reset and goes on by itself.

Status: *implemented* and *tested with fixtures* (sessions, worktrees with real git, the queue, publication lock, hung turns, notifications, migration, sessions on other repositories and repositories opened from a JARVIS session with local git remotes and a fake GitHub API: isolation between sessions, two sessions integrating onto the same base branch, conflicts, pull requests updated without force, protected branches, hiding, interrupting and ending, a runner restart mid-turn, an interrupt the SDK reports by throwing, multiple-choice questions and Claude Code's own questions). The screen was walked in headless Chrome at phone and desktop sizes with the demo; not on a physical iPhone. Not yet validated with a real session on the server, nor with a real GitHub repository.

## How to use it

- **Tabs.** The screen is the title, the tabs, the conversation of the selected tab and the composer, always at the bottom. Each tab is a session with its name and a dot: green while it thinks or works, orange while it waits in line, for the plan or for the owner's answer, red with an error. When the tabs do not fit, the strip scrolls sideways (with a faded edge where more tabs hide, and the mouse wheel on a computer). «+ Nueva» opens a new session on JARVIS at once. A session opened on a repository before 2026-12-19 also shows the repository's name.
- **«⋯» on the selected tab:** Renombrar (the tabs turn into the name's field, already selected; Enter or «Guardar» saves, Escape or «Cancelar» leaves it), Cerrar pestaña and Borrar sesión.
- **Question or work.** A question («¿cómo funciona X?», «¿por qué falló Y?») gets an answer in the same session: the agent may read code, look at the server or run read-only commands, and nothing else happens. A request to build or change something is real work: the agent says how it will approach it, shows its steps as the bar, and every action appears as it happens.
- **Activity.** Consecutive actions fold into one block. While the agent works the block is open and its title is the latest action; once it ends it closes into one line («7 acciones · 2 archivos editados · 1 con error»). Each action opens to its command, the files it touched and the end of what it printed (secrets hidden). At the end of real work a line lists the files the session changed.
- **Close a tab** («Cerrar pestaña», or Delete on a focused tab): only hides it on this device. The session keeps running and its notifications keep coming; if it is working, a line says so. «Cerradas (n)», at the end of the tabs, reopens it.
- **Interrumpir**: stops the current turn of that session only («Listo, frené.»): the request counts as handled, with no retry, no other engine and no notification. A request still waiting in line is dropped the same way.
- **Borrar sesión** (confirmed in the menu itself): stops it, saves what it had not published as a patch (also in the repositories it opened), removes its copies of the code and takes it out of the list. Its history stays in `work.db`.
- **The conversation** scrolls on its own and follows the end while the owner is there; reading older messages is never interrupted, and an arrow brings him back to the latest. Below it, one line says what the session is doing, how many steps it finished (tap to see them), and offers «Interrumpir» or «Reintentar». A wait says what it waits for (the plan, the engines, Claude's login, a cut session) and when it goes on.
- **Reintentar**: shown when a session stopped with an error (a turn that hung, or a cut that may have left a publication or a server operation half done). The owner's request is kept; the retry, or any new message, resumes it with a note to check what was already done before repeating anything.
- **The same message twice.** While the agent has not read a message, the same text sent again is kept once, and an answer tied to a question (`answerTo`) is dropped once the owner already wrote after that question.
- Closing the app or changing screens never stops anything on the server. When the app opens again it asks for the session on screen and gets it whole.

## Flow

```
Construir (web) ──build.request {sessionId}──► server: message in build_messages (work.db), never through the chat model
                                     │
agent runner (host): BuildSessions gives each open session a BuildSession; at most 2 turns at once, the rest «en cola»
   BuildSession resumes its Claude Code session over its own worktree
   text ─► streamed into the chat · tool use ─► activity line, then its result · steps (tool `pasos`) ─► progress bar
   question (tool `preguntar`) ─► answers as buttons, turn ends · owner's new messages ─► folded into the running turn
   pnpm check ─► subagent «revisor» ─► fixes ─► tool `publicar` (one session of the project at a time)
                                     │ a task on project "jarvis", source "build-chat", status ready, with the patch
server: autoPublish signs it ─► publisher (host, user deploy): verify → prepare → apply → commit → checks (GitHub Actions) → push → deploy
                                     │ result
BuildSession: a system note to the session ─► it explains the change to the owner in plain words, or fixes a failure and publishes again
worker: build_notices ─► a push, unless the owner is looking at that session
```

## Pieces

| Piece | Code | Notes |
| --- | --- | --- |
| Screen | `apps/web/src/ui/BuildScreen.tsx`, `BuildTabs.tsx`, `BuildQuestion.tsx`, `BuildSecret.tsx`, `BuildActivity.tsx` | The title, the tab strip with «⋯», «+ Nueva» and «Cerradas», the rename field, the conversation with Markdown replies, activity blocks, questions and masked secret fields, and the status line with the bar, the steps, «Interrumpir» and «Reintentar». Closed tabs live in `localStorage` (`jarvis.build.hidden`). The demo (`?demo`, `apps/web/src/demo/demo-build.ts`) has sessions that answer, ask and can be renamed and deleted. |
| Client state | `apps/web/src/conversation/build-sessions.ts` | Applies `build.chat` and `build.update`, and starts the iPhone Live Activity when a session starts real work. |
| Protocol | `build.list`, `build.request`, `build.stop`, `build.session`, `build.view` → `build.chat`, then `build.update`; `build.repos` → `build.repos` | All carry `sessionId`. `build.list` with `sessions: true` answers the session asked for (or the latest) with the tabs and projects; without it the server answers what clients from before sessions understand (the latest session, no activity lines, statuses folded into idle, working, waiting and offline). `build.request` may carry `answerTo`, the question it answers. `build.session` creates (on JARVIS; `repo` stays only for clients from before 2026-12-19), renames, ends or retries. Each tab carries `project` and `projectName` (JARVIS or `owner/name`). `build.repos` (also only for those clients) lists the owner's repositories, or says why it cannot. A question message carries `options` and, when several can be picked, `multiple`. `build.view` says which session is on screen; the web repeats it every 15 s while Construir is visible and sends `null` when it is hidden. |
| Push | `apps/server/src/build-chat/build-watch.ts`, `apps/server/src/ws/build-channel.ts` | One watch for the whole server instead of a 300 ms poll per open screen: every 250 ms, and only while some client watches, one statement reads three indexed maxima (messages, sessions, publications). Each connection then sends only what changed for its session. A watch ends 45 s after the client last said Construir is open. `BuildWatch.stats` counts checks and changes. |
| Storage | `build_sessions`, `build_messages`, `build_notices`, `build_session_repos` (work migrations 011, 012 and 014), `apps/server/src/build-chat/build-chat-store.ts` | A session row holds its name, project, repository (`repo_json`: `owner/name` and base branch; empty for JARVIS; rows from before 2026-12-18 also carry an unused `publish`), worktree, status, provider session, base commit, steps, publication and liveness. `system` messages are notes for the agent and `tool` messages are its activity (`tool_json`). Every write to a message or a session takes the next `rev`. `build_messages.multiple` marks a question that takes several answers; `build_session_repos` holds the repositories a session opened (requested, ready or failed, its copy and base commit). Migration 011 moved the old single conversation into the session `main`, with its history, provider session and base commit; `build_state` stays untouched so an older version still starts. |
| Server | `apps/server/src/build-chat/build-chat-service.ts`, `build-repos.ts` | Stores the owner's messages, manages sessions (at most 12 open), shows each one, marks the runner offline when its heartbeat is older than 2 minutes, and gives the Live Activity and the widgets the session doing real work. `build-repos.ts` lists the owner's repositories and prepares the copy a repository session starts from, through the same `RepoProjects` tasks use. |
| Runner | `apps/server/src/build-chat/build-sessions.ts`, `build-session.ts`, prompt in `build-prompt.ts`, tools in `build-tools.ts` | `BuildSessions` ticks every second, orders waiting sessions by their oldest unread message, serializes publications per project, and archives ended sessions. `BuildSession` is one conversation. |
| Notifications | `apps/server/src/build-chat/build-notifier.ts` in the worker | Pushes in the «agents» category, with fixed texts that never say what a session is about. |
| Publisher | `apps/server/src/publisher/publisher.ts` | Unchanged flow; since 2026-11-28 it accepts changes anywhere except itself and `infra/scripts/deploy.sh`. |

## A session

- **No confinement (fixed 2026-12-22).** Construir's Claude Code runs without `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`. With that variable, which tasks and the app builder keep, Claude Code 2.1 dropped `bypassPermissions`, turned its Bash sandbox on whatever `sandbox: { enabled: false }` said and let commands write only in the session's own copy: installs failed with `EROFS`, and a session could not write in a repository it had opened. Without it a session writes anywhere the runner's user can (`/srv/jarvis/work`), and its commands can read the runner's Claude login, as «Trust boundaries» says.
- **Claude Code, full permissions.** `permissionMode: bypassPermissions`, the Claude Code preset prompt plus the Construir instructions, and the repository's own `CLAUDE.md` (`settingSources: ["project"]`). There is no Bash sandbox; the boundary is the runner's systemd unit: user `jarvis-agents`, only `/srv/jarvis/work` writable, no Docker and no secrets outside its own token. In its worktree the agent may install dependencies, run any command and use git locally, commits included; it never pushes, and code reaches production only through `publicar`.
- **Permissions in code, not only in the prompt.** Claude Code ignored `bypassPermissions` in the runner and every edit waited for an approval nobody could give (2026-11-28), so a `canUseTool` (`allowEverything`) answers yes; only Claude Code's own `AskUserQuestion` is routed to the owner (see «Questions»). Subagents (`Agent`, `Task`), which the SDK starts in the background by default, are allowed and forced into the foreground (`run_in_background: false`); a model override other than Sonnet or Haiku is dropped. What cannot be observed after the turn is refused with the reason: background commands, remote subagents, `Monitor`, `ScheduleWakeup`, `CronCreate`, `Workflow` and `RemoteTrigger`. The prompt tells the agent to give the concrete reason when the provider or the system does not allow something.
- **Its own copy.** Every session works in a git worktree of a bare clone that Construir keeps per project (`<work>/build-git/jarvis.git`, or `<work>/build-git/<owner>__<name>.git` for a repository; worktrees in `<work>/build/sessions/<id>`), made from the deployed commit (or the latest of the base branch) on its first turn in a few seconds. The session `main` keeps the single checkout Construir had before (`<work>/build/repo`). Copies of one project are made one at a time, since they share its bare clone (two sessions opened at once on a new repository used to race on that clone, 2026-12-18). Nothing goes through `git stash`, which every worktree of a repository shares.
- **No installing before answering.** A turn never runs `setup.sh`: questions start at once. The prompt tells the agent to run the project's `setup.sh` itself before its checks when dependencies are missing or the lockfile changed (the activity shows it).
- **Production moving underneath.** At the start of a turn, a copy without unpublished work moves onto the deployed commit; one with unpublished work stays on its base and the agent gets a note. When it publishes, the work is committed once, rebased onto the deployed commit and left uncommitted again. Conflicts stay marked in the files and in the index, the publication is refused with the files to resolve, and `publicar` refuses again while any is unresolved. After its own publication the copy moves onto the new commit and keeps what the agent wrote after publishing.
- **One conversation per session.** The provider's session id is kept in `build_sessions` and resumed on every message, also after a restart. A turn cut by a deploy or a crash is picked up with a note to the session. If Codex or Antigravity cannot continue its stored thread (`resume_failed`), the session starts a fresh one with the recent history instead of stopping (2026-12-07). Every provider that starts a new session after earlier messages gets the last 24 messages, Claude included.
- **Question or work.** Every turn starts as «thinking». It becomes real work («working») at the first edit (`Edit`, `MultiEdit`, `Write`, `NotebookEdit`), the first call to `pasos`, or `publicar`. Only real work notifies its end, and only real work shows on the Live Activity. A new request that waits «En cola» drops the mark the previous request left, so a question in line never shows there.
- **Concurrency.** At most 2 turns run at once (`BUILD_MAX_RUNNING`, 1 to 4). The runner unit has `MemoryMax=2500M` and `CPUQuota=150%`, shared with tasks and Apps, and each Claude Code session plus a `pnpm check` takes a large part of that. The others show «En cola» and start first come, first served.
- **Publishing.** The `publicar` tool takes a Conventional Commit title and a summary, writes the patch against the base commit and leaves a ready task on the `jarvis` project. One session of a project prepares a publication at a time (an in-process lock), and while another session's publication has not ended, `publicar` answers who is publishing and marks the session as waiting; when that publication ends the waiting session gets a note and publishes. The server publishes it like any reviewed task. A failure goes back to the session to fix, up to three in a row; then it tells the owner and waits.
- **Live turn.** A Claude turn reads a live input instead of a fixed prompt. Every second the runner passes the owner's new messages into it, and Claude Code folds them into the turn between tool calls. The input closes when a result arrives with nothing left queued (`queued_turn_count`). Codex and Antigravity cannot take input mid-turn: there, new messages wait for the next turn.
- **Streaming.** With `includePartialMessages`, the text is written into one message that grows (an edit at most every 150 ms), and the finished text then replaces it. Each tool call is a `tool` line when it starts and is completed with its result: the path, command or search; the end of a command's, subagent's or server operation's output (up to 4,000 characters, or 1,500 for an error); the files an edit touched. Outputs go through the same secret filter as server operations. Reads, searches and edits keep no output. Subagent text and the model's private reasoning are never shown. Codex and Antigravity show no activity lines.
- **Liveness.** A running turn beats in `build_sessions.heartbeat_at` (at most every 15 s). A turn with no message for 25 minutes (no foreground command may run longer than 10), or running for more than 4 hours, is interrupted; if it does not end within a minute it is let go. Either way the session turns «error», keeps the owner's request and says so, and never blocks: «Reintentar» or a new message resumes it.
- **Cuts that cannot be repeated blindly.** When a Codex turn fails after starting a publication or a server operation that changes state, the request is kept and the session turns «error» until the owner retries; the retry note tells the agent to check what was already done. Before 2026-12-18 such a request was dropped.
- **Questions.** The always-loaded tool `preguntar` (for Codex and Antigravity too) posts the question with 2 to 4 answers (`varias: true` lets the owner pick several), notifies the owner and tells the session to end its turn; the session shows «Te espera». Claude Code's own `AskUserQuestion` (1 to 4 questions, single or multiple choice) would wait for a dialog nobody sees, so `canUseTool` posts each of its questions the same way, with the options' descriptions under it, and refuses the call telling the agent to end its turn. The owner's tap (a single question with one choice), his picks sent with «Responder», or his own words arrive as the next message, once. An open question is rebuilt from the messages, so it is still there after a reload.
- **Secrets (2026-12-21).** The always-loaded tool `secreto` (also on Codex and Antigravity) asks the owner for a token or API key through a masked password field right inside Construir (`BuildSecret.tsx`), for a closed list of server destinations (`azure-token`, `vercel-token`, `vultr-key` and `cloudflare-token`, plus any non-secret target metadata such as Azure's organization/pipelines or Cloudflare's account ID so the owner need not visit Configuración first). Submitting the field posts directly to `POST /api/build/secret`, which validates the value against the provider, stores it encrypted on the server and posts a confirmation message without the value: the secret never enters `build_messages`, logs or the agent's context.
- **Interrumpir.** The SDK ends an interrupted turn by throwing; the session checks the stop before treating that as a crash or a provider failure, so the turn ends with «Listo, frené.», its request handled and no retry, failover or notification. A tool cut by the stop shows «Frenado.».
- **Tab names.** The session names its own tab with the `nombre` tool: at the owner's first message, and again only when the request changes subject, always 2 to 5 words in the same format (for example «Nombrar sesiones solas»). A name the owner typed himself is never overwritten (`BuildSession.setName`); the server only remembers in memory which name it set itself, so after a restart a long session keeps its current name.
- **Explanations.** The owner sees the activity, so the prompt asks the agent to explain in words and not paste code or diffs. It answers first, in a few lines, what it understood and how it will approach the request; if a Claude turn reports its steps before writing anything, the answer from `pasos` tells it to write to the owner first.
- **Usage limit.** When Claude refuses, the session turns «waiting» until the reported reset (30 minutes if unknown), then continues on its own. Every wait stores what it waits for as the session's activity, so the screen only mentions the plan when it really is the plan.
- **Main chat.** Publications made by Construir add no notice to the main chat; the session reports them in Construir.

## Other repositories

Since 2026-12-18 (owner's request) Construir works on any of the owner's GitHub repositories too. Since 2026-12-19 (owner's request) there is no project picker: every session starts on JARVIS and opens what it needs. A repository behaves exactly like JARVIS (conversation, live activity, permissions, the limit of 2 turns at once, liveness, the reviewer subagent); only where the code comes from and where it goes change.

- **Opening one.** The always-loaded Claude tool `repositorio` takes `owner/name` or a GitHub link. The runner leaves a request in `build_session_repos`; the server (every second) prepares the repository's copy as below and answers ready or why not («No encontré…», «GitHub no está conectado»). The runner then makes the session's own worktree in `<work>/build/session-repos/<session>/<owner>__<name>` from the repository's bare clone (shared with other sessions, one copy at a time) and the tool answers its folder, telling the agent to follow that repository's own instructions and checks. Calling it again brings the copy up to date unless it holds unpublished work. JARVIS itself is never opened as another repository. Codex and Antigravity do not have the tool.
- **Sessions from before.** A session created on a repository before 2026-12-19 keeps that repository as its own copy and publishes it as before.
- **The copy, as tasks get it.** The server (never the runner) checks the repository with the owner's GitHub connection and clones it, or brings its clone up to date, into `<work>/projects/gh-<owner>-<name>/repo`, exactly as `task_create` does (`RepoProjects.prepare`). The token travels only in an HTTP header from git's environment in the server process and is never written to `.git/config`. The session row is created once that copy is ready; the screen shows «Preparando owner/name…» meanwhile. The runner, which has no GitHub credentials, makes the session's bare clone and worktree from that local copy.
- **The prompt.** It names the repository and its base branch, says it is not JARVIS, how it picks where to publish, and to run the repository's own checks (its README, `CLAUDE.md` or `package.json`). Claude Code loads the repository's own `CLAUDE.md`. The reviewer subagent reviews against the repository's conventions. A repository session has no `servidor` tool: it never sees or operates JARVIS in production.
- **Where it lands (owner's decision, 2026-12-21, replacing the one of 2026-12-18).** Every repository session lands on `base` by default: its work goes straight onto the base branch, with no pull request and nothing for the owner to merge by hand. The repository's own instructions no longer pick the branch. If GitHub protects the branch or requires pull requests, the publisher opens the pull request and squash-merges it right away; if GitHub still blocks that, it stays open and the result says why. Until 2026-12-21 the repository's own instructions decided, with `pull_request` when nothing was said. `publicar` still accepts an explicit `destination` (`base`, the default in Construir, or `pull_request`) and `reason`, kept in `report.destination`.
- **Publishing.** `publicar` with `repositorio` (or, in a session from before, without it) leaves a ready task on the repository's project with its GitHub target, and the server ships it like any reviewed task (`TaskService.autoPublish` → `ProjectShipper`), never through the JARVIS publisher:
  - `base`: first GitHub is asked whether the base branch is protected or under a ruleset that requires pull requests (`GitHubClient.requiresPullRequest`); if so it goes as a pull request and the result says why. Otherwise one commit as the owner goes straight onto the base branch, without force. A ruleset list GitHub will not show is not taken as a block, and a push GitHub rejects falls back to the pull request. Because the repository's instructions asked for the change on the base branch (owner's decision, 2026-12-20), that pull request is then squash-merged by the publisher; if GitHub still demands something (reviews, checks) it stays open and the result says so.
  - `pull_request`: a pull request from the session's own branch `jarvis/construir-<first 8 characters of the session id>`. The first publication creates the branch. Each later one adds a commit on top of what the branch last got from JARVIS (with the latest base as a second parent when the base moved, so the pull request only shows the session's work) and merges whatever someone else pushed there meanwhile. Nothing is force-pushed: a branch JARVIS did not push, or a change pushed there that collides with the session's, stops the publication with the reason, and the session's work stays as it was.
- **Serialized.** One session of a repository prepares a publication at a time (the same in-process lock as JARVIS, per project), and the server ships one project publication at a time. A shipment that a server restart cut ends as failed, saying it may have reached GitHub (`TaskService.recoverShipments` at start-up), so it never blocks the next ones; the session hears it like any failure.
- **The base moving.** After every shipment to a repository, shipped or not, the server updates the local copy from GitHub before marking the publication done. So after a publication onto the base branch the session moves onto its own commit and keeps what it wrote afterwards; when someone else pushed to the base branch, the next `publicar` puts the work on top, keeps conflicts marked and refuses until they are resolved, as with JARVIS. A publication whose patch no longer applies fails at `apply` and goes back to the session.
- **Where it ends up.** Tasks made by Construir (source `build-chat`) stay out of Proyectos, the widgets and the main chat, as before.

## Notifications and the Live Activity

- **Notifications** go out when real work ends («Construir terminó un trabajo»), a publication lands («Construir publicó un cambio»), the agent asks something («Construir necesita una respuesta tuya para seguir»), or a session needs the owner (a hung turn, an uncertain cut, three failed publications, a lost Claude login). Never for a question answered. Nothing is sent for a session the owner had on screen in the last 45 s. The push opens Construir.
- **Live Activity.** The app starts it when a session it shows starts real work, never for a question. It follows that session (or the one publishing) and ends when no session is working or publishing. ActivityKit only starts one while the app is open, so work that starts while the app is closed has notifications but no Live Activity. «Frenar» on the Live Activity interrupts every session that is working.

## Limits

- **No new projects.** A session works on JARVIS or on a repository that already exists. A new project (a private repository plus a Vercel site) is still a task from the chat: a session would have to start from an empty base and switch to the new repository's history after its first publication.
- **The base of a repository** is fetched when a session opens and after each of its publications, not on every message: a session open for days works on the base it last saw until it publishes, and the 3-way apply or the conflict handling above catches what moved.
- **Codex and Antigravity** answer whole turns: no streaming, no activity lines and no input mid-turn.
- **Tabs** that the owner closed are remembered per device.
- **Archives.** An ended session's unpublished work is kept in `<work>/build-archive/<id>.patch`, and that of each repository it opened in `<id>--<owner>__<name>.patch`; nothing deletes those files yet.

## Files and background work

- **Files.** Since 2026-12-03 the owner can attach files to a request (the clip in the Construir composer, like the chat). The server copies them to `<work dir>/build/inbox/<time>-<id>/` (at most 10 files and 200 MB per request, folders older than 14 days are deleted) and the message tells the agent where they are (`build_messages.files_json`, work migration 009). The owner sees the names under their message. They are private: the agent uses them for that request and does not commit them or send them to outside services.
- **No background work.** The session's permission channel with the SDK closes when the turn ends (the live input closes with the turn's last result), so a task that finishes later would hand its notice to a session whose every tool fails with «Stream closed». `allowEverything` refuses those calls and says what to do, and runs subagents in the foreground.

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
- `workspace`: the surveys, the branding work and the recorded meetings of the studio's workspace, read-only, through its own `cli lectura` (`encuestas`, `respuestas` 40 at a time, `marcas`, and since 2026-12-21 `reuniones`, with an optional filter, and `reunion`, one meeting's transcript 150 lines at a time). Never its channels, accounts, files, meeting videos, survey links or the hashes that tell answers apart (owner's decisions, 2026-12-19 and 2026-12-21).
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

## The owner's GitHub and Vercel accounts

Since 2026-12-22 (owner's decision) a JARVIS session can do anything the owner asks in his GitHub and Vercel accounts without ever holding their tokens. The always-loaded Claude tool `cuenta` takes a service, a method, an API path and an optional JSON body. The runner leaves the request in `<work>/account-api/requests`; the server (every second) makes the call with the token stored encrypted in `service_accounts`, adds the Vercel team that owns the owner's domain, and writes the status and the body, through the secret filter, to `<work>/account-api/results` (`apps/server/src/build-chat/account-api.ts`). A request leaves the folder before its call starts, so a restart never repeats one.

Refused in code, on both sides: buying, renewing or transferring a domain (the owner's decision each time), and deleting a whole repository, Vercel project or domain. Everything else those APIs allow goes through: renaming a repository, its settings and secrets, DNS records, project domains, environment variables. A session on another repository does not get the tool. Codex and Antigravity do not have it.

Status: *implemented*, *tested with fixtures*; not yet run by a real session.

## Trust boundaries

- **The owner chose speed over gates (2026-11-28).** The Construir session has full permissions in its checkout and publishes without approvals. What it publishes runs with the app's privileges, which include the owner's personal data, and a change to the Dockerfile or compose runs with Docker's on the next deploy.
- **What still holds.** The publisher refuses unsigned requests, patches that changed after signing and any change to itself, to `infra/scripts/deploy.sh` or to `.github/`, the CI that checks it. It waits for every check and rolls back a failed deploy, and GitHub always matches production.
- **Same UID.** The server container and the agent runner both run as UID 10001, so the spool cannot tell them apart; the signature exists for that reason. The signing key lives in `jarvis.env` and `/etc/jarvis/publisher.env`, which the runner cannot read.
- **Other repositories.** A session working on a repository runs that repository's code (install scripts, tests, and its Claude Code project settings, hooks included) with Construir's permissions and no sandbox. It never gets the GitHub token or the `servidor` tool, but it can read what the runner's user can (below). Code the owner does not trust is better handled as a task, whose agents run sandboxed.
- **The accounts tool.** `cuenta` acts on GitHub and Vercel with the owner's rights. A prompt injection that reached a session could change repository settings or DNS records with it; it cannot buy, nor delete a whole repository, project or domain, and it never sees the token.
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
