import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import type { AgentBackend, AgentRunRequest, AgentRunResult } from "./agent-backend.js";
import {
  DEFAULT_PROVIDER_SETTINGS,
  isProviderEnabled,
  normalizeProviderSettings,
  prefixSessionId,
  providerOrder,
  sessionOwner,
  stripSessionPrefix,
  type NormalizedProviderSettings,
  type ProviderId,
} from "../runtime/provider-router.js";
import { ALL_PROVIDERS } from "../runtime/model-profiles.js";

type Health = Record<ProviderId, { retryAt: number; lastError?: string }>;

export function readAgentProviderSettings(path: string): NormalizedProviderSettings {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const validMode = value.mode === "automatic" || ALL_PROVIDERS.includes(value.mode as ProviderId);
    const validPrimary = ALL_PROVIDERS.includes(value.primary as ProviderId);
    const validAntigravity = value.antigravityEnabled === undefined || typeof value.antigravityEnabled === "boolean";
    const validFamily = value.antigravityFamily === undefined || ["auto", "gemini", "claude"].includes(String(value.antigravityFamily));
    const validOrder = value.fallbackOrder === undefined || (Array.isArray(value.fallbackOrder) && value.fallbackOrder.every((id) => ALL_PROVIDERS.includes(id as ProviderId)));
    if (validMode && validPrimary && typeof value.claudeEnabled === "boolean" && typeof value.codexEnabled === "boolean" && validAntigravity && validFamily && validOrder) {
      return normalizeProviderSettings(value as Partial<NormalizedProviderSettings>);
    }
  } catch { /* use defaults */ }
  return { ...DEFAULT_PROVIDER_SETTINGS };
}

function handoff(request: AgentRunRequest, from: ProviderId): string {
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
  private health: Health = { claude: { retryAt: 0 }, codex: { retryAt: 0 }, antigravity: { retryAt: 0 } };

  constructor(private readonly backends: Partial<Record<ProviderId, AgentBackend>>, private readonly settingsPath: string, private readonly statePath: string, private readonly now: () => number = Date.now) {
    this.runsCommands = Object.values(backends).some((backend) => backend?.runsCommands === true);
    try {
      const state = JSON.parse(readFileSync(statePath, "utf8")) as Partial<Health>;
      for (const id of ALL_PROVIDERS) {
        if (state[id] && typeof state[id]!.retryAt === "number") this.health[id] = state[id]!;
      }
    } catch { /* fresh state */ }
  }

  private save(): void {
    const tmp = `${this.statePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.health), { mode: 0o600 });
    renameSync(tmp, this.statePath);
  }

  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    const settings = readAgentProviderSettings(this.settingsPath);
    const candidates = providerOrder(settings).filter((id) => !!this.backends[id] && isProviderEnabled(settings, id) && this.health[id].retryAt <= this.now());
    if (!candidates.length) return { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "No subscription provider available", retryAfterMs: 60_000 } };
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
        if (this.health[id].lastError) { this.health[id] = { retryAt: 0 }; this.save(); }
        return wrapped;
      }
      last = wrapped;
      if (!(["usage_limit", "auth", "unavailable", "timeout"] as string[]).includes(result.error.code) || request.signal.aborted) return wrapped;
      this.health[id] = { retryAt: this.now() + (result.error.retryAfterMs ?? (result.error.code === "usage_limit" ? 30 * 60_000 : 60_000)), lastError: result.error.code };
      this.save();
      previous = id;
    }
    return last ?? { costUsd: 0, turns: 0, models: [], error: { code: "unavailable", message: "No coding backend available" } };
  }
}
