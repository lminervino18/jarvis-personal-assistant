import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { providerFailoverErrors, type AgentBackend, type AgentRunRequest, type AgentRunResult } from "./agent-backend.js";
import {
  DEFAULT_PROVIDER_SETTINGS,
  enabledProviders,
  parseProviderSettings,
  prefixSessionId,
  sessionOwner,
  stripSessionPrefix,
  type NormalizedProviderSettings,
  type ProviderId,
} from "../runtime/provider-router.js";
import type { ClaudeAccounts } from "../runtime/claude-accounts.js";
import { AgentProviderHealth } from "./provider-health.js";

/** The settings the server mirrors into the work folder; defaults when missing or invalid. */
export function readAgentProviderSettings(path: string): NormalizedProviderSettings {
  try {
    return parseProviderSettings(JSON.parse(readFileSync(path, "utf8"))) ?? { ...DEFAULT_PROVIDER_SETTINGS };
  } catch {
    return { ...DEFAULT_PROVIDER_SETTINGS };
  }
}

/** The prompt for a session that takes over interrupted work: the verified Git state first, then the request. */
export function handoff(request: AgentRunRequest, from: ProviderId): string {
  // A repository may configure fsmonitor or other helpers. The transfer probe must not
  // execute repository-controlled helpers in the credential-bearing runner process.
  const status = spawnSync("git", ["-c", "safe.directory=*", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "status", "--short", "--branch"], {
    cwd: request.dirs.cwd,
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 32_000,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: "/tmp", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
  });
  const state = status.status === 0 ? status.stdout.slice(0, 30_000) : "Git status unavailable; inspect the workspace directly.";
  return `[Transferencia verificada de JARVIS: ${from} se interrumpió por cuota o indisponibilidad. Conservá el objetivo original, inspeccioná el directorio actual, los cambios existentes y las pruebas antes de actuar. No repitas comandos ni efectos persistentes sin comprobar si ya se realizaron.\nEstado Git:\n${state}\nFin de transferencia]\n\n${request.prompt}`;
}

/** Reads the owner's shared provider settings and switches coding phases at a safe backend boundary. */
export class AgentProviderRouter implements AgentBackend {
  readonly name = "agent-provider-router";
  readonly runsCommands: boolean;
  /** The runner's circuits, shared with Construir and Apps so all of them skip a provider that just failed. */
  readonly health: AgentProviderHealth;

  constructor(private readonly backends: Partial<Record<ProviderId, AgentBackend>>, private readonly settingsPath: string, statePath: string, private readonly now: () => number = Date.now, claudeAccounts?: ClaudeAccounts) {
    this.runsCommands = Object.values(backends).some((backend) => backend?.runsCommands === true);
    this.health = new AgentProviderHealth(statePath, now, claudeAccounts);
  }

  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    const enabled = enabledProviders(readAgentProviderSettings(this.settingsPath), (id) => !!this.backends[id], "creation");
    const candidates = enabled.filter((id) => this.health.usable(id));
    if (!candidates.length) {
      const retryAt = this.health.nextRetryAt(enabled);
      return { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "No subscription provider available", retryAfterMs: retryAt ? Math.max(60_000, retryAt - this.now()) : 60_000 } };
    }
    let previous: ProviderId | undefined;
    let last: AgentRunResult | undefined;
    for (const id of candidates) {
      const backend = this.backends[id]!;
      const nativeSession = sessionOwner(request.resumeSessionId);
      const nativeId = nativeSession === id ? stripSessionPrefix(request.resumeSessionId) : undefined;
      // A circuit may already be open after a restart. The first candidate can therefore
      // differ from the owner of the saved native session without a failed call in this run.
      const transferFrom = previous ?? (nativeSession !== id ? nativeSession : undefined);
      const result = await backend.run({ ...request, prompt: transferFrom ? handoff(request, transferFrom) : request.prompt, resumeSessionId: nativeId });
      const wrapped = { ...result, ...(result.sessionId ? { sessionId: prefixSessionId(id, result.sessionId) } : {}) };
      if (!result.error) {
        this.health.succeeded(id);
        return wrapped;
      }
      last = wrapped;
      if (!providerFailoverErrors.has(result.error.code) || request.signal.aborted) return wrapped;
      this.health.failed(id, result.error.code, result.error.retryAfterMs);
      previous = id;
    }
    if (!last?.error) return { costUsd: 0, turns: 0, models: [], error: { code: "unavailable", message: "No coding backend available" } };
    const retryAt = this.health.nextRetryAt(enabled);
    return retryAt ? { ...last, error: { ...last.error, retryAfterMs: Math.max(60_000, retryAt - this.now()) } } : last;
  }
}
