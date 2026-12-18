import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { ClaudeAccounts } from "../runtime/claude-accounts.js";
import { ALL_PROVIDERS } from "../runtime/model-profiles.js";
import type { ProviderId } from "../runtime/provider-router.js";
import type { AgentErrorCode } from "./agent-backend.js";

export interface ProviderCircuit {
  retryAt: number;
  lastError?: string;
}

const COOLDOWN_MS: Partial<Record<AgentErrorCode, number>> = { usage_limit: 30 * 60_000, auth: 5 * 60_000 };
const DEFAULT_COOLDOWN_MS = 60_000;

/** The agent runner's circuits as saved on disk; a missing or unreadable file means every provider is usable. */
export function readProviderCircuits(path: string): Record<ProviderId, ProviderCircuit> {
  const circuits = Object.fromEntries(ALL_PROVIDERS.map((id) => [id, { retryAt: 0 }])) as Record<ProviderId, ProviderCircuit>;
  try {
    const saved = JSON.parse(readFileSync(path, "utf8")) as Partial<Record<ProviderId, ProviderCircuit>>;
    for (const id of ALL_PROVIDERS) {
      const circuit = saved[id];
      if (circuit && typeof circuit.retryAt === "number") circuits[id] = { retryAt: circuit.retryAt, ...(typeof circuit.lastError === "string" ? { lastError: circuit.lastError } : {}) };
    }
  } catch { /* fresh state */ }
  return circuits;
}

/**
 * Each provider's circuit in the agent runner, shared by tasks, Construir and Apps: a provider that
 * failed for its own reasons (quota, login, outage) is skipped until it can be retried. The server
 * reads the same file to show the owner what the runner sees. With the owner's Claude accounts, Claude's
 * quota and login belong to each account: Claude works while one of them can.
 */
export class AgentProviderHealth {
  private circuits: Record<ProviderId, ProviderCircuit>;

  constructor(private readonly path: string, private readonly now: () => number = Date.now, private readonly claudeAccounts?: ClaudeAccounts) {
    this.circuits = readProviderCircuits(path);
  }

  usable(id: ProviderId): boolean {
    return this.circuits[id].retryAt <= this.now() && (!this.accountsOf(id) || this.claudeAccounts!.pick() !== undefined);
  }

  /** When the first of these providers can be tried again; undefined when one is usable now. */
  nextRetryAt(ids: readonly ProviderId[]): number | undefined {
    if (ids.length === 0 || ids.some((id) => this.usable(id))) return undefined;
    return Math.min(...ids.map((id) => this.retryAt(id)));
  }

  failed(id: ProviderId, code: AgentErrorCode, retryAfterMs?: number): void {
    if (this.accountsOf(id) && (code === "usage_limit" || code === "auth")) return;
    this.circuits[id] = { retryAt: this.now() + (retryAfterMs ?? COOLDOWN_MS[code] ?? DEFAULT_COOLDOWN_MS), lastError: code };
    this.save();
  }

  private accountsOf(id: ProviderId): boolean {
    return id === "claude" && this.claudeAccounts !== undefined;
  }

  private retryAt(id: ProviderId): number {
    const circuit = this.circuits[id].retryAt;
    if (!this.accountsOf(id)) return circuit;
    return Math.max(circuit, this.claudeAccounts!.blocked()?.retryAt ?? circuit);
  }

  succeeded(id: ProviderId): void {
    if (!this.circuits[id].lastError && this.circuits[id].retryAt === 0) return;
    this.circuits[id] = { retryAt: 0 };
    this.save();
  }

  private save(): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.circuits), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}
