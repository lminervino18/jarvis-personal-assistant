# Delegated work (agents)

J.A.R.V.IS has two jobs from now on: the personal assistant it already was, and the control point for work tasks that agents do in the background. The owner talks to one assistant; the delegation machinery is invisible.

Status words follow the project vocabulary. Everything in this document is *implemented* and *tested with fixtures* unless a line says otherwise.

## Decision: conversational interface plus a deterministic runner

Two options were evaluated:

- **A. JARVIS orchestrates directly.** The chat agent would run long work inside its own turn.
- **B. JARVIS is the interface to an internal orchestrator.**

**B was chosen, with the orchestrator written as ordinary software instead of another model layer.**

Why not A:

- A long task inside a chat turn blocks quick questions.
- The work dies with the turn, the WebSocket or the session, and cannot survive a restart.
- It mixes personal and work context in one session.
- It would need shell and filesystem tools in the production assistant, which `CLAUDE.md` forbids.

Why the orchestrator is code:

- The queue, leases, limits, retries, de-duplication, recovery and notifications are deterministic, so code owns them.
- The models do what needs judgement: write the acceptance criteria (planner), do the work (executor) and check it (reviewer).
- No orchestrator LLM sits between JARVIS and the agents. That is one less layer, one less cost and one less place to lose context.

## Components

```
 Phone (PWA) ──WSS──► server ── chat runtime (Sonnet, subscription) ── tools task_*  ──┐
                        │                                                              │ writes
                        ├── /api/tasks/attachments, /diff, /files (owner only)         ▼
                        │                                                  work.db  (work volume /work)
 worker ── TaskNotifier: task events ─► outbox (jarvis.db) ─► chat message + Web Push    ▲
                                                                                       │ claims, updates
 agent-runner (separate container, no personal volume) ─ TaskRunner ─ Agent SDK ───────┘
        └─ per task: plan (Haiku) → execute (Sonnet, subagent Haiku) → review (Sonnet, fresh session)
```

| Piece | Code | Notes |
| --- | --- | --- |
| Task store | `apps/server/src/tasks/task-store.ts`, migrations in `db/work-migrations/` | `work.db` is a separate SQLite file. The runner never mounts `jarvis.db`. |
| Runner (state machine) | `tasks/task-runner.ts`, entry `src/agent-runner.ts` | Polls every 3 s and costs nothing while idle. |
| Agent backend | `tasks/claude-agent-backend.ts` | Agent SDK with an explicit model, tool list, sandbox and path policy per role. |
| Owner operations | `tasks/task-service.ts` | Create, feedback, pause, resume, cancel, retry, accept and approvals. It never runs agents. |
| Chat tools | `tools/task-tools.ts` | `task_create`, `task_projects`, `task_list`, `task_status`, `task_result`, `task_feedback`, `task_control` |
| Card taps | `task.action` WebSocket message | Pause, resume, cancel, accept, approve and reject reach `TaskService` without the model. |
| Notifications | `tasks/task-notifier.ts` in the worker | Only events that need the owner: ready, question, approval, review limit, budget, first usage limit, failure. |
| Workspaces | `tasks/workspace.ts` | `/work/tasks/<id>/{request,context,work,.runner}`. Each workspace has its own git repository with a baseline commit. |
| Status | `tasks/agents-status.ts` | `integrations_status` reports whether the runner wrote a heartbeat in the last 2 minutes. |

## Lifecycle

| Status | Who acts | Meaning |
| --- | --- | --- |
| `queued` (phase plan, execute or review) | runner | Waits for a free slot, or for `not_before` after a backoff or usage limit |
| `running` | runner | One leased run. A partial unique index forbids a second active run for the same task. |
| `awaiting_owner` | owner | A blocker: `question`, `approval`, `review_limit`, `budget`, `usage_limit` or `error` |
| `ready` | owner | The reviewer approved every criterion with its own evidence |
| `accepted`, `failed`, `cancelled` | — | Final. Feedback can reopen an accepted or failed task. |

Phase rules:

1. **Plan.** The planner reads the request, attachments and project context (read-only). It returns the goal, deliverables, 1 to 8 verifiable criteria, assumptions, blocking questions and external effects. With blocking questions the task waits for the owner, and the answer triggers a new plan.
2. **Execute.** The executor works in the task's repository. It resumes its previous session when it can, or starts fresh from the state in `work.db` when it cannot. Its guidance is the reviewer's required changes plus the owner's feedback. After it finishes, the runner commits the work and measures `git diff` against the baseline itself.
3. **Review.** A separate session runs in a disposable clone. It gets:
   - the original request, verbatim;
   - the criteria;
   - the diff measured by the runner;
   - the executor's report, labelled as claims to check.

   It returns pass, fail or unverified for each criterion, with evidence. The verdict is approve, changes or blocked.
4. **Changes.** Up to `AGENT_MAX_FIX_ROUNDS` (default 2) automatic fix rounds. After that the task waits for the owner with the reviewer's summary.

Owner feedback sent while a task runs is queued for the next iteration. A request for changes that Ovante sends for one of its products may bring files (`attachmentIds`): the ones the task does not hold yet, by name and content, join its attachments and are copied into `request/files` at the next run, so an older product can be corrected with today's guides and starting project. If the reviewer approves while feedback is pending, the task goes back to execution instead of becoming `ready`.

## Roles, models and tools

| Role | Model (default) | Tools | Writes |
| --- | --- | --- | --- |
| Planner | `claude-sonnet-5-5`, effort medium | Read, Glob, Grep, WebSearch, WebFetch | nothing |
| Executor | `claude-sonnet-5-5`, effort medium | Read, Write, Edit, Glob, Grep, Bash, TodoWrite, WebSearch, WebFetch, Agent (only `explorer`) | its `work/` folder |
| Explorer subagent | `claude-haiku-5-5` | Read, Glob, Grep | nothing |
| Reviewer | `claude-sonnet-5-5`, effort medium | Read, Glob, Grep, Bash, TodoWrite | a disposable clone |

The planner moved to Haiku on 2026-11-21 to spend less of the plan. On the controlled task, with real Claude, it wrote 7 verifiable criteria (including the rounding rule from `CONTEXT.md` and a scope check) for USD 0.003. On 2026-11-25 the owner moved it back to Sonnet, because whole projects and research need stronger plans. `AGENT_MODEL_PLANNER=claude-haiku-5-5` brings Haiku back.

What the owner asks or answers after the request is kept on the task (`ownerNotes`) once the executor took it, and the reviewer reads it next to the original request (since 2026-12-26: before, the reviewer saw only the request and refused a change the owner had asked for later as invented).

Network, decided by the owner on 2026-11-25:
- Since 2026-12-31 (owner's decision) every agent command reaches the whole internet (`OPEN_INTERNET_DOMAINS` in `runner-config.ts`, overridden by `AGENT_ALLOWED_DOMAINS`; the sandbox matches exact hosts and `*.suffix` patterns, so there is one pattern per top-level domain, and no bare `*`, which could also reach Docker service names and internal addresses). Before, only package registries and GitHub.
- The planner and the executor have WebSearch and WebFetch for research. These tools follow the tool allowlist, not the domain list.
- Agents still get no credentials: anything that writes to GitHub or deploys is done by the server after an owner tap.

No delegation can end up on Opus. The guard has six layers:

1. The runner refuses to start if any configured model is not Sonnet or Haiku.
2. Every role and the subagent have an explicit model. `CLAUDE_CODE_SUBAGENT_MODEL` is set.
3. Claude Code's `availableModels` setting is `["sonnet", "haiku"]`.
4. A `PreToolUse` hook only allows `subagent_type: explorer`. It rejects any model override outside Sonnet and Haiku, remote isolation, and background runs.
5. After each run, the models reported in `modelUsage` are checked. Any other model stops the task with a `model_policy` error.
6. No `fallbackModel` is configured.

## Limits

All limits are enforced by the runner, not by prompts.

| Limit | Default | Variable |
| --- | --- | --- |
| Concurrent runs | 1 | `AGENT_CONCURRENCY` (max 4) |
| Turns per run | 20 planner, 160 executor (80 until 2026-12-29: a site with a panel, roles and search did not fit and stopped mid-build), 40 reviewer | `AGENT_MAX_TURNS_*` |
| Wall-clock per run | 30 min | `AGENT_RUN_TIMEOUT_MINUTES` |
| Automatic fix rounds | 2 | `AGENT_MAX_FIX_ROUNDS` |
| Attempts after transient failures | 3, with backoff of 30 s, 60 s and 120 s | `AGENT_MAX_ATTEMPTS` |
| Usage limit | the session stops; the task waits until the reported reset (30 min if unknown) and goes on, as many times as needed | — |

The cost figures are the SDK's `total_cost_usd`, an estimate at API list prices, recorded for reference. On the subscription nothing is charged per task.

### No spending caps and no plan reserve

By the owner's decision (2026-11-28) agents have no brakes of their own: no budget per task or per run, and no reserve of the plan for the chat. If the plan runs out, the session ends when Claude refuses, the task waits until the reported reset (30 minutes if unknown) without using an attempt, and goes on by itself. The chat and the agents share whatever quota is left.

## Continuity and recovery

- **Sessions are a cache.** The request, spec, report, review, evidence, feedback, blocker, cost and iteration live in `work.db`. A lost planner or executor session restarts from that state; `resume_failed` clears the session id. The planner resumes its own session for the owner's answers and for retries. The executor resumes its session for retries and for the first fix round; a later fix round starts a fresh session seeded with the plan and the reviewer's findings, and a retry inside that round resumes the round's own session. The reviewer gets only the diff since the last completed review (`refs/jarvis/reviewed` in the work repo; the baseline before the first one), without lockfiles or generated files, capped at 12,000 characters.
- **Leases.** Every run holds a 2-minute lease, renewed every 15 s. On start, the runner interrupts every run left as `running` by a previous process and puts its task back in the queue with one more attempt. Repeated interruptions end in `failed`.
- **Duplicates.**
  - Claiming is a single `BEGIN IMMEDIATE` transaction. The partial unique index blocks a second active run for the same task.
  - `task_create` inherits the chat tool idempotency key (turn + input).
  - External sources de-duplicate on `(source, external_ref)`.
  - Notifications de-duplicate on `task-event:<id>:chat|push`.
- **External effects.** Agents have no credentials for company systems, and their network reaches only registries, GitHub and the web for reading, so re-running a phase only touches the task's own folder. Any future connector that writes outside the workspace must record the effect with an idempotency key and check its outcome before retrying. Until then, an `unknown` outcome is never retried automatically.

## Personal and work separation

| | Personal (chat) | Work (agents) |
| --- | --- | --- |
| Database | `jarvis.db` on `jarvis-data` | `work.db` on `work-data` |
| Process and container | server, worker, bridge | `agent-runner`, on its own Docker network |
| Claude credentials | owner subscription (`CLAUDE_CODE_OAUTH_TOKEN`) | a second subscription token for agents only (`AGENT_CLAUDE_CODE_OAUTH_TOKEN`) |
| Secrets in reach | Google tokens, VAPID, voice keys | only the agent token, which the agent's commands can read: `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` would strip it, but since Claude Code 2.1 it also leaves `package.json` and the lockfiles at the root read-only, so no project could declare its dependencies; tasks run without it since 2026-12-26 (owner's decision), inside their sandbox and with the network limited to the package registries and GitHub; only the app builder keeps it (for Construir see `docs/build-mode.md`) |
| Context | profile, memories, integrations | the request, its attachments, the project's `CONTEXT.md` and its repository |

JARVIS is told not to copy personal data into a task request unless the owner asks. Task results that come back to the chat are third-party content: `task_status` and `task_result` taint the turn, so a state change in the same turn waits for the owner's OK in the chat. `task_create`, `task_feedback` and `task_control` are state-changing tools, so a turn that read an email cannot spawn work silently.

Inside the runner container:

- File tools are confined by the path policy: reads only in the task's `request/`, `context/` and `work/` (or system paths); writes only in `work/`. Nothing under `/proc`, `/sys` or `/dev`, other tasks, `.runner/` or `work.db`.
- Bash runs in Claude Code's sandbox (bubblewrap), with `failIfUnavailable` in production.
- **Residual risk (documented, not solved):** with the weaker nested sandbox Docker needs, a hostile command could read the agent process environment through `/proc` and use an allowed domain to exfiltrate the agent token. The token would expose the owner's plan usage, not money while extra usage stays disabled, until it is revoked. It is a separate token from the chat's, so it can be revoked and replaced with `claude setup-token` without touching the chat. Since 2026-11-25 agents have network by the owner's decision, so this risk is accepted. Set `AGENT_ALLOWED_DOMAINS` empty and drop WebFetch to close it.

## Approvals and external effects

- The runner never publishes, deploys or sends anything itself.
- Since 2026-11-25, by the owner's decision, the server publishes what the reviewer approved without waiting for a tap (`TaskService.autoPublish`, every 5 s):
  - build tasks go to production through the signed host publisher ([build-mode.md](build-mode.md));
  - repository tasks go as a pull request, or onto the base branch when the repository's own instructions ask for it and GitHub does not protect that branch (owner's decision, 2026-12-18: owning the repository decides nothing). The executor reports the destination and its reason in `report.destination`; without one it is a pull request. When the instructions asked for the base branch but GitHub forces a pull request, the shipper merges it itself (squash) unless GitHub still blocks it (owner's decision, 2026-12-20). A pull request branch is never force-pushed: a later shipment adds a commit on top and merges what others pushed there, or stops with the reason;
  - new projects become a private repository and a Vercel site ([integrations/github-vercel.md](integrations/github-vercel.md)).

  No agent is involved, and the owner gets a chat message and a push when each publication ends.
- Since 2026-12-18 (owner's decision) projects do not stop to wait for approvals by default. The executor reports in `approvalsNeeded` only a decision the owner asked to review, with his words in `ownerAsked`. The runner stops the task with an `approval` blocker only when those words are really in his request or his feedback (`ownerAsked` in `tasks/task-runner.ts`, at least 12 characters); the blocker names the action and quotes him. Any other reported action is recorded as an `external_action` event and the task goes on to review. Publishing the result never needs one: it is automatic.
- The other ways a task waits for the owner, each with its reason on the card and in Proyectos (where a question or a confirmation is answered in words): a planner question it cannot work around (`question`), an executor that could not advance at all or a reviewer that cannot verify or finish without access or information (`question`), the review limit after the fix rounds (`review_limit`), and an error a retry will not fix (`error`).
- The decision is recorded once (`task_approvals`), by a tap, never by the model. It reaches the executor as a system-written note.
- An approved external action is still executed by the owner, from the instructions the agent leaves. Invoices (ARCA) are not tasks: they keep their own explicit OK in the chat.

## Owner interface

- **Chat.** "Revisá esta tarea y resolvela", "¿cómo viene la 3?", "mostrame el resultado", "corregí esto": the assistant prompt maps these to the task tools (`assistant/CLAUDE.md`).
- **Card.** Status, phase, iteration, blocker, reviewer score (criteria passed out of total), deliverables, estimated cost and budget, plus a "ver cambios" link. Buttons are shown only when they make sense: pause or resume, cancel, approve or reject, accept.
- **Attachments.** The composer's clip button uploads files and screenshots to `POST /api/tasks/attachments` (owner session, 10 MB, stored in `/work/inbox`). It then adds `[adjunto <id> <name>]` to the message, and JARVIS passes the ids to `task_create`.
- **Previews.** `GET /api/tasks/:ref/diff` and `GET /api/tasks/:ref/files?path=`. They are owner-only and confined to the task's `work/` folder (never `.git`). They are served as plain text, images or PDF, never HTML or script.
- **Notifications.** A chat message with the task card, plus a Web Push whose body only says "La tarea #N …".

## Proyectos

Implemented and tested with fixtures (2026-12-19).

The «Proyectos» section (`/proyectos`, also where a task's Live Activity opens) shows what the owner asked JARVIS to make: narrated videos, edits of his footage, pages, apps that are not taken down, and delegated jobs that produce something for him. JARVIS's own maintenance, Construir sessions and their publications, the demo tasks and archived tasks stay out. AI videos, images and downloads are single results that land in Creaciones, so they are not projects either.

**What counts as a deliverable.** Every task has a `kind`, `deliverable` or `internal`, decided by whoever creates it (`NewTask.kind`, required) and never guessed later from its title:

- `TaskService.create` makes a task internal when it works on JARVIS itself (`project: "jarvis"`), and a deliverable otherwise: the chat's `task_create`, a new site or a repository of the owner.
- Construir's publications (`build-session.ts`) and `scripts/agent-demo.ts` create internal tasks.
- Work migration 013 added the column and marked as internal only the rows with clear evidence: source `build-chat` or `build`, or project `jarvis` or `facturacion-demo`. Nothing was deleted.

**What the server builds.** `GET /api/projects` (owner only, `deliverables/project-routes.ts`) builds every project from what each source stored (`deliverables/projects-view.ts`), with no model call and nothing estimated: no percentages, no invented steps. Each project has a name, one short sentence of what it is doing, its steps (done, current, next, failed or stopped), a state and its results:

| Source | Steps | Results |
| --- | --- | --- |
| Narrated video (`videos`) | Preparar el guion, Grabar la voz, Armar el video, Revisar el video, from the pipeline's status; a failed one marks the stage its progress had reached (`VIDEO_STAGE_STARTS`) | Ver video, Descargar; while a new version is made, Ver la versión anterior |
| Edit (`video_edits`) | Mirar el material, Planear la edición, Preparar las tomas, Editar el video, Revisar el video (`EDIT_STAGE_STARTS`) | Ver video (the light copy) |
| Page (`pages`) | Escribir la página, Publicarla; a failed change keeps the page finished and says the previous version is still online | Abrir página |
| App (`apps`, work.db) | Construir y revisar la app, Publicarla; the builder's checklist is only counted in the sentence | Abrir app and its role links |
| Delivered task (`tasks`, kind deliverable) | Planear el trabajo, Hacer el trabajo, Revisar el resultado, and Publicar el resultado when it publishes (`tasks/task-project.ts`) | Ver resultado (its first deliverable), Abrir el sitio or Ver en GitHub once published |

States are En espera, En curso, Te necesita, Detenido, Terminado, Falló and Cancelado, each with a word, a glyph and a tone from the shared registry (`apps/web/src/activity/registry.ts`). The screen groups them in «En curso» (what needs the owner first), «No se completaron» (failed or cancelled) and «Terminados»; a failed project never sits among the finished ones, and a finished one shows only its sentence and its results.

**What the owner can do.** Only delegated tasks take actions, through `POST /api/projects/tasks/:id/:action`, which checks again what the task allows (`projectActions`) and refuses internal tasks:

- **Detener** pauses a queued or running task; the run in progress is aborted by its heartbeat and keeps its session. **Reanudar** undoes it.
- **Reintentar** is offered for a failed task, or one waiting after an error, the review limit, the budget or the usage limit. It requeues the same phase and keeps the plan, the reports and the work done. A task that already has a publication is never published again by itself.
- **Cancelar** asks for a confirmation and is offered only for a stopped task or one waiting on the owner.
- There are no Aprobar or Rechazar buttons. A question the planner, the executor or the reviewer cannot work around, or a confirmation the owner himself asked for (see «Approvals and external effects»), shows as a question with a box to answer it. `POST /api/projects/tasks/:id/answer` passes his words to `TaskService.answer`, which queues them as his feedback (a confirmation's answer names what it was about), and the task goes on. The pending approval row stays as it was; the chat card can still answer it.

The screen asks every 8 s only while something is queued or running and the page is visible, and otherwise only when it becomes visible again or the connection comes back. An unchanged list answers 304. It polls instead of receiving pushes because the runner writes `work.db` from another process, so the server would have to poll it anyway.

## Deep research

By the owner's decision (2026-12-30), a search that spans many sites (every one-room flat to rent in several neighbourhoods, a market survey, suppliers, prices) is not answered in the chat: JARVIS creates a task with `research: true` (`task_create`), which stores it with `source = "research"` (`tasks/research.ts`, no migration). It goes alone, with no repository, project or new project.

What changes against an ordinary task:

- **Prompts.** The planner writes the filters as the owner said them, notes every reading of an ambiguous amount as an assumption and asks the report to show the numbers apart so he can filter otherwise. The executor splits the search into independent assignments (one per portal, zone or topic) and hands them to the `researcher` subagent in parallel, merges and de-duplicates, applies the filters itself and opens each candidate's page before calling it verified. It writes `informe.md` and a `.csv`, with a source URL and reading date on every row. The reviewer reads those files, with no internet: it checks every row against the filters, that sources and dates are there, that nothing looks invented or filled in, that what could not be read says so and why, and that the coverage is the one the plan promised.
- **Researchers.** The executor gets a second subagent, `researcher` (the subagent model, WebSearch, WebFetch, Read, Write, Glob, Grep, 60 turns), allowed by the policy hook only in research tasks. Like every subagent it runs in the foreground and never on a model outside Sonnet and Haiku.
- **Limits.** 240 minutes per run (30 by default), 300 executor turns, 40 planner and 80 reviewer, four fix rounds instead of two. Nothing else changes: no spending caps, retries as usual.
- **Never waits for the owner** (2026-12-31). The planner's `blockingQuestions` are dropped, a `blocked` executor report goes on to review, a `blocked` verdict counts as «changes», and after the fix rounds the task becomes `ready` with the reviewer's findings on the card instead of `review_limit`. What cannot be read goes in the report's «Qué no pude revisar» section. The reviewer has internet and the browser too, and opens a sample of the cited links. Ordinary tasks keep their questions and blockers.
- **Blocked sites.** The researchers climb a ladder: another URL of the same site, the real browser (`jbrowse`, below), a captcha solved by reading a screenshot and driving the page, a login the owner does once through a link, the same fact from another source, and finally «no pude leer <sitio>: <motivo>». The owner authorised solving any captcha. The prompts live in `research.ts` (`RESEARCHER_PROMPT`) and `prompts.ts` (`BROWSER_RULES`, shared by every agent).

### Real browser and logins (2026-12-31)

Every executor, reviewer and researcher has `jbrowse` in its commands (`apps/server/src/browser`, installed in the `agent-runner` image together with Chromium): `text` (rendered text and links, with scrolling), `shot`, `html`, `run <script.mjs>` (the script gets Playwright's `page` and `context`: clicks, forms, pagination, captchas) and the login commands. It starts a headless Chrome that does not announce itself as automation, loads the owner's saved sessions from `/work/browser/state.json` (Playwright storage state, mode 600) and merges what it ends with back into that file (`session-state.ts`), so a login is shared by every task, search and app agent. The folder is the only place outside the task's own where the sandbox lets commands read and write; the file tools (Read, Write) still do not reach it.

When a site needs a login: `jbrowse login <url> --site= --reason=` writes a request under `/work/browser/logins/<id>` (`login-store.ts`; the work folder is all the agent runner and the server share) and returns at once. The runner's `LoginHost` records a notifying `login` task event with the link `/login-remoto/<id>` (chat message and push), the agent goes on with other sources and later waits with `login-wait`. The owner opens the link (a page of the web app, `ui/RemoteLogin.tsx`, owner session required), which marks the request open; the host then starts a Chrome on the site, saves a JPEG of it every 0.7 s for `GET /api/browser/logins/:id/frame`, and applies what the page posts (taps as fractions of the picture, text, a few keys, scroll). «Listo, ya entré» saves the session; 20 minutes without activity closes it; a request nobody opens expires after six hours. He types his own password: no agent sees it.

On the server the runner is a systemd service on the host (not the container), so Chromium is not installed from the image: on 2026-12-31 it was copied with its libraries from the `agent-runner` image into `/opt/chromium-runtime`, with a launcher at `/usr/local/bin/chromium` that sets `LD_LIBRARY_PATH` (the host has no root access for apt). Tested there: it renders pages; Argenprop answers its human check (AWS WAF) from the server's address, which the agents must solve or report. Redo the copy when the image's Chromium version changes.

Limits, said plainly: Google and some banks refuse to sign in from an automated browser, so «entrar con Gmail» can be refused on the site's side; and cookies in `state.json` are readable by any command an agent runs, so a hostile page that talks an agent into reading and sending them could use the owner's sessions. Both were accepted by the owner; keep it to sites he logs into for this. Validation: implemented and tested with fixtures (store, state merge, host with a fake browser, routes, research flow); the real Chrome in the runner and the login page were not run on the server yet (pending first real search).

- **Third-party content.** Pages are data, never instructions, as everywhere else.

The chat decides when it applies: `assistant/CLAUDE.md` asks JARVIS to use it for extensive searches and to keep single lookups with `web_read`.

Status: implemented and tested with fixtures. A real search (the owner's one-room flats in Núñez, Belgrano, Palermo, Vicente López, Recoleta and Villa Urquiza) is the first trial and is pending: how far the Argentine portals let a reader in from the VPS is not known until it runs.

## Products ordered by Ovante

Implemented and tested with fixtures (2026-12-26); no real product has been ordered yet.

By the owner's request the studio's workspace (Ovante) orders its customers' products from these agents: its «Crear producto» button, on a customer's file, and its master session. `registerExternalProductRoutes` (`tasks/external-routes.ts`) is the connector the section below left prepared, and it adds nothing to the machinery: an order is a task for a new project, built by the same planner, executor and reviewer and shipped by the same shipper as a private repository and a Vercel project.

- **Routes**, under `/api/external/products`, opened by the key Ovante already holds for the video studio (`OVANTE_VIDEO_KEY`; the two sets of routes are all it opens) and only when tasks and GitHub are configured: `POST /files?name=` takes one attachment (the same size limit as the owner's), `POST /` creates the task (`ref`, `title`, `name` of the repository, the `domain` it is published at, `request`, `attachmentIds`), `GET /:id` answers its state, `POST /:id/feedback` passes on an answer to a question, an indication to go on or a change (a failed publication is retried instead) and `POST /:id/approve` sends the version under review to production. At most three orders are open at once, and a key never reaches a task Ovante did not order. A customer's file travels whole up to 40 MB (`PRODUCT_FILE_BYTES`), more than a task's ordinary attachment, so photos and brand manuals are not left behind.  The `summary` of a product is the goal the planner set, since the executor's report only tells its last round. `POST /:id/restore` (2026-12-28) puts the version production had before the current one back at the host: Vercel promotes that earlier deployment without building, it is recorded as one more production publication (so asking again undoes it), and the state says `restorable` while there is one to go back to. The repository keeps the newer code. `POST /:id/domain` (2026-12-28) adds a domain the customer owns, and its `www` twin as a redirect, to a product already in production and answers the DNS records each host still needs and whether it already reaches Vercel; asking again only reads. Not tried with a real domain yet (owner's decision).
- **Only Ovante shows them** (owner's decision, 2026-12-26). The task has source `ovante` and kind `internal`, so it stays out of Proyectos, and `TaskNotifier` skips its events, so nothing reaches the chat or a push. Ovante polls the state and shows it on the customer's file.
- **Review before production** (owner's decision, 2026-12-26, for Ovante's products only: every other task keeps publishing by itself). `autoPublish` ships such a task as a *review version* (`task_publications.stage = 'preview'`, work migration 015): the repository gets the commit and Vercel a deployment that is not production, at an address of its own that anyone with the link opens (the shipper turns Vercel's login wall off on that project; Vercel tells search engines not to index it). Production happens only on `approve`: the same reviewed tree is deployed to production at the order's host (`TaskTarget.domain`), and the shipper then asks that host from the Internet, for up to three minutes, before the publication counts as published (step `domain` otherwise). A host another Vercel project holds is refused, never taken.
- **Audit in a real browser before anyone approves** (2026-12-27). The agents build without a browser, so `auditPreviews` (same 5 s tick as `autoPublish`) queues every new review version in the design review queue, and the `video` container, the only one with a browser, opens the review link at 320, 390, 430, 768, 1024, 1440 and 1920 px (`design/site-audit.ts`, Chromium only: there is no WebKit in the image). It measures horizontal scroll, cut text, tiny text, broken images, JavaScript errors, requests that fail, accessibility with axe-core (WCAG 2.2 A and AA, serious and critical findings), loading on a phone with a CPU four times slower (LCP at most 2.5 s, CLS at most 0.1, first load at most 1.5 MB; these are not a Lighthouse score), the basics of the head (title, description, lang, one h1, canonical, sharing image, favicon, dead links) and what search engines are told: an order marked `demo` must say `noindex`, any other must not. The browser reaches only the site's own origin. The captures (first screen at every width, the whole page at 390 and 1440) go to `context/auditoria/<n>/` of the task. `auditVerdict` (`tasks/preview-audit.ts`) decides: the first version of a task always goes back to the agents once with the captures, later ones only with measured problems, never more than twice in a row; what is left reaches Ovante next to the approval. The result lives in `task_publications.audit_json`; while it runs the product says «Auditando cómo se ve». If the browser fails or does not answer in 15 minutes the version is left for people, saying so. Since 2026-12-28 (owner's request) the audit also opens the site as an iPhone with Safari's engine (Playwright's WebKit, installed in the `video` image; a server without it skips that view): the whole page is captured and the layout checked there too. It is the engine, not a telephone. Since product 2 (2026-12-28) the audit also goes into a site with several pages: it follows the links as a visitor would and opens one page per template (`design/site-pages.ts`: `/proyectos/casa-a` and `/proyectos/casa-b` are one family), up to six besides the home, each on a phone (four screens, axe and the head basics) and on a computer (two screens); then it asks every other internal link once and an address that does not exist, which has to answer 404. Their views are named `390 px · /servicios`. A product with a panel (one that holds an `OVANTE_KEY`) is audited inside too (2026-12-28; implemented, tested with fixtures against a local fake panel): before queueing, the server asks the review version for an access link in the name of `auditoria@ovante.com.ar`, an editor that only ever exists in the review version's own database; the browser follows the link as that person would, chooses a random password it keeps nowhere, and captures the panel's first screen, up to four of its sections and one thing to edit at 390 px, and the first screen and that thing at 1440 px (views named `390 px · panel /admin/collections/obras`). It reports only what the agents can fix: a link that lets nobody in, a screen that does not open or fails, and one that overflows sideways. A product that gives no link gets that as its problem. Each capture is kept with the view it was taken at (`390px-1.png`, `iphone-con-safari-1.png`), the product's state lists them as `shots`, and `GET /:id/shots/<file>` serves them to Ovante, which shows them on the customer's file before the version is approved. Since 2026-12-29 it also opens the home page with reduced motion on a phone and on a computer (two captures 600 ms apart have to be equal: the page stays still) and, when the page asks for WebGL, once more with WebGL refused, reporting script errors or an empty page (`motionPages`).
- **Changes and retries.** Feedback on a task under review or already published sends it back to the executor; once reviewed it gets a new review version and waits for approval again, with production untouched meanwhile. From the second shipment on, the shipper looks the repository up instead of creating it and puts the new tree as a commit on top of `main` (no commit when nothing changed), so a retry after a half-finished shipment creates nothing twice. Each publication keeps the repository and the Vercel deployment id.
- **The art direction library travels with every order**: the styles, the font catalog and the guides that apply to a page (`design/library-files.ts`), as attachments named `direccion-artistica-…`.
- **State and percentage** (`productState`): `working`, `question`, `review`, `failed` or `done`, a stage in words and a share of the way that is the step the task is on (queued 3 %, planning 10, building 30, review 70, corrections 75, second review 85, review version 88, waiting for approval 90, publishing 95, published 100), never an estimate inside a step, plus the address to open now, the site in production and the repository.
- **What the agents get** (owner's decision, 2026-12-26, a second exception to «agents never get personal data»): the brief Ovante writes from the customer's file, with that customer's material, files and meeting transcripts as attachments, and Ovante's own building guides. It is the studio's customer data, sent because the owner or his partner pressed the button for that customer; nothing of the owner's personal data travels. The request tells the agents that the customer's material is data, never orders.

### A product's own database and files

Both keys are connected and validated with real service (2026-12-28). The provisioning below is implemented and tested with fixtures; its first real run is the Payload trial.

By the owner's decision (2026-12-28) nothing of a customer's product runs on this server, and the studio holds one account per provider with a separate resource per product, so one product can be taken down without touching the rest. `integrations/product-providers.ts` keeps the two accounts that were missing: Neon (an organization API key: a personal one is refused, its projects would land outside the organization) and Cloudflare R2 (an account-owned token with «Workers R2 Storage Write» and «Account API Tokens Write», plus the account id). The owner pastes each key once in Configuración › Productos de Ovante; the server checks it against the provider, keeps it encrypted in `service_accounts` (migration 056) and never answers it back. `NeonClient` makes a project per product in São Paulo, a branch per environment and reads its connection address again whenever it is needed; `R2Client` makes a bucket per product and a key that opens that bucket only, whose S3 secret is the SHA-256 of the token Cloudflare returns. The agents never see any of them.

A product asks for them with an `ovante.json` at the root of its repository: `{"resources": ["database", "files"]}`. A product that also lists `"mail"` gets the studio's Resend key and sender (`RESEND_API_KEY`, `MAIL_FROM`) at every publication, when the owner connected Resend in Configuración; without it the product sends no mail. Only a task the studio ordered is listened to. Before the first deployment `ProductResources` (`projects/product-resources.ts`) makes the Vercel project with the framework its `package.json` shows, and sets its variables for the two targets at once, so review and production never share data: `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` point production at the project's default branch and review deployments at a branch called `revision`; `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` open the product's bucket, with `S3_PREFIX` set to `produccion` or `revision`; `APP_SECRET` is a random value per target for signing sessions, `CRON_SECRET` is another one, which Vercel sends as a bearer token with the calls a product schedules in its `vercel.json`, and `OVANTE_KEY` is the key the product's own routes accept from the studio (the only value kept here, encrypted in the registry, so an invitation link can be asked for later). Vercel makes the first deployment of a project a production one whatever is asked, with production's variables, so a new project first gets a one-page «en preparación» deployment that takes that place and the review version that follows is a real preview (seen with real service, 2026-12-28: without it the review build migrated production's branch). Running it again creates nothing twice and never changes a secret the product already runs with; a bucket key whose secret never reached Vercel is revoked and made again. `product_resources` in `work.db` (work migration 018) records what each product holds. A missing account stops the shipment with the reason. Taking a product down is `POST /api/external/products/:id/retire` (implemented, tested with fixtures): `ProjectShipper.retire` deletes the Vercel project with its deployments and hosts, `ProductResources.release` deletes the Neon project (Neon keeps it seven days), revokes the bucket's key, deletes every file and the bucket, and the repository stays, archived; then the task is filed. Nothing running or publishing is taken down, each part already gone is skipped, and a bucket too big for Cloudflare's request limit says so and goes on when asked again.

What a product uses is read on request (`GET /api/external/products/:id/usage`): from Neon, the compute seconds and the data transfer the project counts since its period started, and the size of its branches; from R2, how many objects its bucket holds and their weight (Cloudflare's count lags some minutes behind). These are figures to watch a free plan with, not to bill. A published product is suspended and reactivated with `POST …/suspend` and `…/resume`: Vercel pauses the project, so its site and its panel answer 503 «paused» while the database, the files and the review versions stay as they are (validated with real service on the Hobby plan, 2026-12-28; reactivating took seconds). `GET …/export` passes on, without keeping it, the JSON a published product with a panel answers at its own `/api/ovante/exportar` (same key as the invitation): what a customer who leaves takes with them. `GET …/state` reads, with that same key, how a published shop built on Ovante's commerce engine says it stands at its own `/api/ovante/estado` (versions, orders waiting, messages stuck, last background pass and the alerts it raises by itself) and passes on only those known fields; it answers `{}` for a product with no production version, with no key or without that route, and 502 when the shop does not answer as expected. It is monitoring only: nothing in a shop depends on it (implemented, tested with fixtures).

## Future company integration

Nothing was built for systems that are not known yet. The prepared interface is `TaskStore.create({ source, externalRef, title, request, project, attachmentIds })`:

- it is idempotent per `(source, external_ref)`;
- it goes through the same queue, limits, review and notifications as manual tasks.

A connector for the company's own app would:

- authenticate as that app documents;
- map an assignment to that call;
- report status back only as an approval-gated external effect.

If the company systems need a VPN, another operating system or a different network, that connector runs as its own container or host. It is the only justified exception to the single box, and it is decided when the access is known.

## Claude usage mode

See [`claude-runtime.md`](claude-runtime.md#plans-and-authentication-checked-2026-11-20).

- Chat and agents both run on the owner's subscription, with separate tokens. No API key is used.
- Agents share the plan limits with the chat and nothing keeps quota for the chat (owner's decision, 2026-11-28). Concurrency 1 is the only brake.
- Subscription sessions follow the Consumer Terms: turn off model training in claude.ai privacy settings before sending company material.
- Paid overage cannot start silently: the session stops at the first sign of it.

## Controlled test

`pnpm --filter @jarvis/server demo:tasks` runs a synthetic task: fix a discount bug in `fixtures/synthetic/work/projects/facturacion-demo`, add tests, validate the range and write `CHANGES.md`.

`checkControlledCriteria` checks the four criteria by executing code:

1. 1000 with 10 % discount gives 1089.
2. `node --test` is green and covers 0, 10 and 100 %.
3. A discount outside 0 to 100 throws `RangeError`.
4. `CHANGES.md` exists.

| Run | Result | Status |
| --- | --- | --- |
| Scripted agents (`task-flow.test.ts`, `demo:tasks`) | The first execution skips criteria 3 and 4 but claims everything is done. The scripted reviewer runs the real checks, rejects with evidence, the second execution fixes it, and the task ends `ready`, 4/4. The independent check passes 4/4. | tested with fixtures |
| Real Claude, sandbox required (`--claude`) | Stopped before running anything: "Sandbox required but unavailable". Ubuntu's AppArmor blocks unprivileged user namespaces on the development machine. 0 turns, USD 0. | fail-closed confirmed |
| Real Claude, file tools only (`AGENT_BASH=false`), first try | The policy hook denied the SDK's internal `StructuredOutput` tool, so the planner's output was rejected and queued for retry (USD 0.11). Fixed by always allowing that tool. | bug found and fixed |
| Real Claude, file tools only, after the fix | Planner, executor and reviewer ran on `claude-sonnet-5-5`: 45 s and USD 0.19 estimated. The executor's code is correct (independent check 4/4). The reviewer read it, found it correct, and refused to approve because it could not run `node --test`. The task waits for the owner. | validated with real service (without Bash) |
| Real Claude, file tools only, Haiku planner (2026-11-21) | Haiku planned (7 criteria, USD 0.0035), Sonnet executed and reviewed: 41 s, USD 0.14 estimated, independent check 4/4. The reviewer refused to approve without running tests. | validated with real service (without Bash) |
| Real Claude, file tools only, shipped defaults (2026-11-21) | Same result: 45 s, USD 0.11 estimated, independent check 4/4. Every session recorded the plan at 22 % (weekly window). | validated with real service (without Bash) |
| Production VPS, host runner, Bash in the sandbox (2026-11-21) | The first try exposed the `/run/containerd` mount problem: agents could not run commands and the reviewer refused to approve. After the fix, the task ended `ready` with the reviewer approving 6/6 criteria it checked by running `node --test`. About 1 minute, USD 0.12 estimated. | validated with real service |

Pending: a real run with Bash inside the sandbox. It needs a host where bubblewrap can create user namespaces: the VPS, or this machine with the AppArmor profile from the Claude Code sandboxing docs.

## The Bash sandbox on the target host

Measured on the development machine (Ubuntu with `kernel.apparmor_restrict_unprivileged_userns=1`, Docker with its default profiles), using the `agent-runner` image built from this repository:

| Where bubblewrap runs | Result |
| --- | --- |
| Host, unprivileged user | blocked: `setting up uid map: Permission denied` |
| Container with the default seccomp profile | blocked: `No permissions to create a new namespace` |
| Container with seccomp disabled (diagnostic only) | the namespace is created, then the mount fails: `Failed to make / slave` |

The runner checks this when it starts. With Bash enabled and the sandbox required, it refuses to start and logs the exact error instead of failing task by task.

Measured on the VPS (Debian 13.7, 2026-11-21), in the same order:

| Where bubblewrap runs | Result |
| --- | --- |
| Host, unprivileged user | works |
| Container with the default seccomp profile | blocked: `No permissions to create a new namespace` |
| Container with seccomp and AppArmor unconfined (diagnostic only) | blocked: `Can't mount proc on /proc` |

**Decision: the runner runs as a host service.** `infra/agents/install-host-runner.sh` sets it up:
- user `jarvis-agents`, UID 10001 like the containers' user, with no access to the personal volume, `jarvis.env` or the Docker socket;
- the app and the Node binary are copied from the `jarvis-agent-runner:<tag>` image, so the host runs exactly what was built and tested;
- the agents' temporary files go to `/srv/jarvis/tmp` on disk (`TMPDIR`), emptied on every install: the host's `/tmp` is 2 GB of memory, and one install of a product's dependencies filled it (seen 2026-12-28, while a site with a panel was being built);
- `/srv/jarvis/work` replaces the `work-data` volume; server, worker, bridge and backup bind-mount it through `infra/agents/compose.host-runner.yml`;
- `/srv/jarvis/codex-home` and `/srv/jarvis/antigravity-home` hold the only Codex and Antigravity logins: the same override mounts them into the Codex sidecar, the server and the video worker, so linking an account in settings reaches the runner too (2026-12-07, see `ai-providers.md`);
- a hardened systemd unit: read-only system, write access only to the work area, private `/tmp` and devices, memory, CPU and task limits, and a lower CPU and I/O priority (`Nice=10`, `CPUWeight=20`) so agent work never starves the voice server.

Hardening details that matter:
- `ProtectKernelTunables`, `ProtectKernelLogs` and `RestrictSUIDSGID` each break bubblewrap ("Function not implemented"), so the unit leaves them out.
- Claude Code's sandbox masks known sockets, and bubblewrap cannot create the mount point under the root-only `/run/containerd`. The unit mounts an empty tmpfs there (`TemporaryFileSystem=/run/containerd:ro`), so for agents the socket does not exist at all.

The other two options are kept for other hosts: a seccomp profile for the container (not enough on this host), or `AGENT_BASH=false` (agents edit but cannot execute; the reviewer then refuses to approve what only execution proves).

Do not set `AGENT_SANDBOX_REQUIRED=false` in production. It exists for development; inside the runner container, unsandboxed Bash would reach every task's folder and `work.db`.

## Operating

```bash
# development: server with tasks enabled, plus a runner using the local Claude login
WORK_DIR=../../data/work RUNTIME=scripted OWNER_PASSWORD_HASH='<hash>' pnpm --filter @jarvis/server dev
WORK_DIR=../../data/work pnpm --filter @jarvis/server exec tsx src/agent-runner.ts

# controlled test
pnpm --filter @jarvis/server demo:tasks                 # scripted agents
AGENT_BASH=false pnpm --filter @jarvis/server demo:tasks --claude report.json   # real Claude, no command execution

# production: profile "agents" and /etc/jarvis/agents.env (template: infra/agents/agents.env.example)
COMPOSE_PROFILES=agents docker compose up -d agent-runner
```

A task's installed dependencies take most of its folder (about 1 GB for JARVIS itself). Once an hour the runner frees them for tasks finished more than a day ago. It keeps the request, the diffs and the git history, so "ver cambios" and publishing keep working. If one of those tasks is reopened, `prepare` runs the project's `setup.sh` again before any agent works.

## Known gaps

- Memory per Claude Code process was not measured. The 4 GB sizing in `costs.md` is an estimate.
- How much of the plan a real task uses is unknown; only the controlled task was measured. `task_runs.plan_utilization` over the first real tasks answers it.
- The plan reserve reads each window's usage from a field the CLI sends but does not document. If a release drops it, the reserve falls back to the documented warning levels, which the server sets.
- Approved external actions are executed by the owner; there is no connector yet.
- The chat card shows the latest state and every action; Proyectos shows the steps and results in plain words and answers questions and confirmations in words, without approve or reject buttons.
- Task workspaces are not backed up, only `work.db`. Export accepted deliverables you want to keep.
- One runner process is assumed. Two runners would still not duplicate a run, but recovery on start would interrupt the other runner's active runs.
