import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { openMigratedDatabase, workMigrations } from "./db/database.js";
import { createLogger } from "./logger.js";
import { AppBuilder } from "./apps/app-builder.js";
import { AppStore } from "./apps/app-store.js";
import { BuildChatStore } from "./build-chat/build-chat-store.js";
import { BuildSessions } from "./build-chat/build-sessions.js";
import { LoginHost } from "./browser/login-host.js";
import { LoginStore } from "./browser/login-store.js";
import { OpsSpool } from "./ops/server-ops.js";
import { agentEnvironment, ClaudeAgentBackend } from "./tasks/claude-agent-backend.js";
import { CodexAgentBackend } from "./tasks/codex-agent-backend.js";
import { AntigravityAgentBackend } from "./tasks/antigravity-agent-backend.js";
import { AgentProviderRouter, readAgentProviderSettings } from "./tasks/agent-provider-router.js";
import { ClaudeAccounts } from "./runtime/claude-accounts.js";
import { safeAntigravityEnv } from "./runtime/antigravity-runtime.js";
import { AccountApiSpool } from "./build-chat/account-api.js";
import { loadRunnerConfig } from "./tasks/runner-config.js";
import { TaskRunner } from "./tasks/task-runner.js";
import { TaskStore } from "./tasks/task-store.js";
import { WorkLayout } from "./tasks/workspace.js";

const config = loadRunnerConfig();
const logger = createLogger(config.logLevel);

if (config.agent.bash && config.agent.sandboxRequired) {
  const proc = config.agent.weakerNestedSandbox ? ["--bind", "/proc", "/proc"] : ["--proc", "/proc"];
  const probe = spawnSync("bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", ...proc, "--unshare-user", "--unshare-net", "--die-with-parent", "true"], { encoding: "utf8" });
  if (probe.status !== 0) {
    logger.fatal(
      { detail: `${probe.stderr ?? ""}${probe.error?.message ?? ""}`.trim().slice(0, 300) },
      "the Bash sandbox cannot start on this host; fix user namespaces (docs/agents.md) or set AGENT_BASH=false",
    );
    process.exit(1);
  }
}
const db = openMigratedDatabase(join(config.workDir, "work.db"), workMigrations);
const claudeAccounts = new ClaudeAccounts({
  listPath: join(config.workDir, "claude-accounts.json"),
  statePath: join(config.workDir, "claude-account-state.json"),
  root: config.claudeAccountsDir,
});
const claudeBackend = new ClaudeAgentBackend({
  ...config.agent,
  accounts: claudeAccounts,
  onDenied: (role, tool, reason) => logger.warn({ role, tool, reason }, "agent tool denied"),
});
const settingsPath = join(config.workDir, "ai-providers.json");
const codexBackend = new CodexAgentBackend({
  binary: process.env.CODEX_BINARY ?? "codex",
  ...(process.env.CODEX_AGENT_MODEL ? { model: process.env.CODEX_AGENT_MODEL } : {}),
  roleModels: {
    ...(process.env.CODEX_PLANNER_MODEL ? { planner: process.env.CODEX_PLANNER_MODEL } : {}),
    ...(process.env.CODEX_EXECUTOR_MODEL ? { executor: process.env.CODEX_EXECUTOR_MODEL } : {}),
    ...(process.env.CODEX_REVIEWER_MODEL ? { reviewer: process.env.CODEX_REVIEWER_MODEL } : {}),
  },
  timeoutMs: config.agent.timeoutMs,
});
const antigravityBinary = process.env.ANTIGRAVITY_BINARY ?? "agy";
const antigravityInstalled = spawnSync(antigravityBinary, ["--version"], { env: safeAntigravityEnv(), timeout: 3_000 }).status === 0;
const antigravityBackend = antigravityInstalled
  ? new AntigravityAgentBackend({
      binary: antigravityBinary,
      family: () => readAgentProviderSettings(settingsPath).antigravityFamily,
      ...(process.env.ANTIGRAVITY_AGENT_MODEL ? { model: process.env.ANTIGRAVITY_AGENT_MODEL } : {}),
      roleModels: {
        ...(process.env.ANTIGRAVITY_PLANNER_MODEL ? { planner: process.env.ANTIGRAVITY_PLANNER_MODEL } : {}),
        ...(process.env.ANTIGRAVITY_EXECUTOR_MODEL ? { executor: process.env.ANTIGRAVITY_EXECUTOR_MODEL } : {}),
        ...(process.env.ANTIGRAVITY_REVIEWER_MODEL ? { reviewer: process.env.ANTIGRAVITY_REVIEWER_MODEL } : {}),
      },
      timeoutMs: config.agent.timeoutMs,
    })
  : undefined;
const backend = new AgentProviderRouter(
  { claude: claudeBackend, codex: codexBackend, ...(antigravityBackend ? { antigravity: antigravityBackend } : {}) },
  settingsPath,
  join(config.workDir, "ai-agent-provider-state.json"),
  Date.now,
  claudeAccounts,
);
const taskStore = new TaskStore(db);
const layout = new WorkLayout(config.workDir);
const runner = new TaskRunner({ store: taskStore, layout, backend, limits: config.limits, log: logger, timezone: config.timezone });
const build = new BuildSessions({
  chats: new BuildChatStore(db),
  maxRunning: Math.min(4, Math.max(1, Number(process.env.BUILD_MAX_RUNNING ?? 2) || 2)),
  tasks: taskStore,
  layout,
  model: config.agent.models.executor,
  reviewerModel: config.agent.models.reviewer,
  env: { ...agentEnvironment(config.agent, false), CI: "true" },
  accounts: claudeAccounts,
  log: logger,
  timezone: config.timezone,
  ops: new OpsSpool(join(config.workDir, "ops")),
  accountApi: new AccountApiSpool(join(config.workDir, "account-api")),
  backends: { codex: codexBackend, ...(antigravityBackend ? { antigravity: antigravityBackend } : {}) },
  providerSettings: () => readAgentProviderSettings(settingsPath),
  health: backend.health,
});

const apps = new AppBuilder({
  store: new AppStore(db),
  workDir: config.workDir,
  model: config.agent.models.executor,
  reviewerModel: config.agent.models.reviewer,
  env: { ...agentEnvironment(config.agent), CI: "true" },
  accounts: claudeAccounts,
  log: logger,
  backends: { codex: codexBackend, ...(antigravityBackend ? { antigravity: antigravityBackend } : {}) },
  providerSettings: () => readAgentProviderSettings(settingsPath),
  health: backend.health,
});

const logins = new LoginHost({
  store: new LoginStore(join(config.workDir, "browser")),
  log: logger,
  notify: (request, path) => {
    if (!request.taskId || !taskStore.get(request.taskId)) return;
    const reason = request.reason ? ` (${request.reason})` : "";
    taskStore.addEvent(request.taskId, "login", `Necesito que entres a ${request.site}${reason} para seguir: [abrir el navegador](${path})`, true, new Date(), { loginId: request.id });
  },
});

const heartbeatFile = process.env.AGENT_HEARTBEAT_FILE ?? "/tmp/agent-runner-heartbeat";
const heartbeat = setInterval(() => writeFileSync(heartbeatFile, String(Date.now())), config.limits.pollMs);
writeFileSync(heartbeatFile, String(Date.now()));

const shutdown = async (signal: string) => {
  logger.info({ signal }, "agent runner shutting down");
  clearInterval(heartbeat);
  await Promise.all([runner.stop(), build.stop(), apps.stop(), logins.stop()]);
  db.close();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

logger.info(
  {
    concurrency: config.limits.concurrency,
    models: config.agent.models,
    subagentModel: config.agent.subagentModel,
    auth: config.agent.oauthToken ? "claude_subscription_token" : process.env.NODE_ENV === "production" ? "external_subscription_only" : "local_login",
    antigravityInstalled,
    sandboxRequired: config.agent.sandboxRequired,
  },
  "agent runner started",
);
runner.start();
build.start();
apps.start();
logins.start();
