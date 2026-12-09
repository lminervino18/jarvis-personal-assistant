import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import type { RouteHelpers } from "../app.js";
import { CodexConnection } from "./codex-runtime.js";
import type { AntigravityAccountMonitor } from "./antigravity-runtime.js";
import {
  DEFAULT_PROVIDER_SETTINGS,
  isProviderEnabled,
  normalizeProviderSettings,
  parseProviderSettings,
  type NormalizedProviderSettings,
  type ProviderId,
  type ProviderRouter,
  type ProviderSettings,
  type RouterState,
} from "./provider-router.js";
import type { PendingTurnStore } from "../conversation/pending-turn-store.js";
import { readProviderCircuits } from "../tasks/provider-health.js";
import { ALL_PROVIDERS } from "./model-profiles.js";

/** What the agent runner (Construir, Apps and tasks) currently skips, and why; empty when all work there. */
export function agentProviderView(path: string | undefined, now = Date.now()): Partial<Record<ProviderId, { retryAt: string; lastError: string }>> {
  if (!path) return {};
  const circuits = readProviderCircuits(path);
  return Object.fromEntries(
    ALL_PROVIDERS.flatMap((id) => {
      const circuit = circuits[id];
      return circuit.retryAt > now && circuit.lastError ? [[id, { retryAt: new Date(circuit.retryAt).toISOString(), lastError: circuit.lastError }]] : [];
    }),
  );
}

export class ProviderSettingsStore {
  private current: NormalizedProviderSettings;
  constructor(private readonly path: string, private readonly mirrorPath?: string) {
    let stored: NormalizedProviderSettings | undefined;
    try { stored = parseProviderSettings(JSON.parse(readFileSync(path, "utf8"))); } catch { /* first start */ }
    this.current = stored ?? { ...DEFAULT_PROVIDER_SETTINGS };
    if (mirrorPath) this.writeMirror(this.current);
  }
  get(): NormalizedProviderSettings { return { ...this.current, fallbackOrder: [...this.current.fallbackOrder], creationOrder: [...this.current.creationOrder] }; }
  save(settings: ProviderSettings): void {
    const normalized = normalizeProviderSettings(settings);
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(normalized), { mode: 0o600 });
    renameSync(tmp, this.path);
    this.writeMirror(normalized);
    this.current = normalized;
  }

  private writeMirror(settings: NormalizedProviderSettings): void {
    if (!this.mirrorPath) return;
    const tmp = `${this.mirrorPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(settings), { mode: 0o600 });
    renameSync(tmp, this.mirrorPath);
  }
}

export class ProviderStateStore {
  constructor(private readonly path: string) {}
  read(): RouterState | undefined {
    try { return JSON.parse(readFileSync(this.path, "utf8")) as RouterState; } catch { return undefined; }
  }
  save(state: RouterState): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

/** Only published Codex account fields; never infer a balance or reset from percentages. */
export function codexUsageSnapshot(auth: Record<string, unknown>, limits: Record<string, unknown> | undefined, checkedAt: string): Record<string, unknown> {
  const buckets = (limits?.rateLimitsByLimitId ?? { codex: limits?.rateLimits }) as Record<string, Record<string, unknown> | undefined>;
  const windows = Object.entries(buckets).flatMap(([bucket, item]) => ["primary", "secondary"].flatMap((name) => {
    const window = item?.[name] as Record<string, unknown> | undefined;
    return window && typeof window.usedPercent === "number" ? [{ bucket, name, usedPercent: window.usedPercent, durationMinutes: window.windowDurationMins, resetsAt: typeof window.resetsAt === "number" ? new Date(window.resetsAt * 1000).toISOString() : undefined }] : [];
  }));
  const creditBucket = buckets.codex ?? (Object.keys(buckets).length === 1 ? Object.values(buckets)[0] : undefined);
  const credits = creditBucket?.credits as Record<string, unknown> | undefined;
  const reportedBalance = typeof credits?.balance === "string" ? credits.balance : undefined;
  const plan = auth.planType ?? Object.values(buckets).find((item) => typeof item?.planType === "string")?.planType ?? null;
  return { connected: true, account: auth.email ?? auth.id ?? null, plan, ...(typeof limits?.ordinaryUsageAllowed === "boolean" ? { ordinaryUsageAllowed: limits.ordinaryUsageAllowed } : {}), windows,
    ...(credits ? { credits: { hasCredits: credits.hasCredits === true, unlimited: credits.unlimited === true, ...(reportedBalance ? { balance: reportedBalance } : {}) } } : {}), checkedAt };
}

export class CodexAccountMonitor {
  private cached?: { at: number; data: Record<string, unknown> };
  private login?: CodexConnection;
  constructor(private readonly binary: string, private readonly cwd: string) {}

  async read(force = false): Promise<Record<string, unknown>> {
    if (!force && this.cached && Date.now() - this.cached.at < 2 * 60_000) return this.cached.data;
    const connection = new CodexConnection(this.binary, this.cwd);
    try {
      await connection.initialize();
      const account = await connection.request("account/read", { refreshToken: false });
      const auth = account.account as Record<string, unknown> | undefined;
      if (!auth || auth.type !== "chatgpt") {
        const data = { connected: false, checkedAt: new Date().toISOString() };
        this.cached = { at: Date.now(), data };
        return data;
      }
      let limits: Record<string, unknown> | undefined;
      try { limits = await connection.request("account/rateLimits/read", { excludeResetCreditDetails: true }); } catch { /* not available */ }
      const data = codexUsageSnapshot(auth, limits, new Date().toISOString());
      this.cached = { at: Date.now(), data };
      return data;
    } catch (error) {
      if (this.cached) return { ...this.cached.data, stale: true };
      throw error;
    } finally { connection.close(); await connection.waitClosed(); }
  }

  async startLogin(): Promise<Record<string, unknown>> {
    this.login?.close();
    const connection = new CodexConnection(this.binary, this.cwd);
    this.login = connection;
    let result: Record<string, unknown>;
    try {
      await connection.initialize();
      result = await connection.request("account/login/start", { type: "chatgptDeviceCode" });
    } catch (error) {
      connection.close();
      await connection.waitClosed();
      if (this.login === connection) this.login = undefined;
      throw error;
    }
    void (async () => {
      try {
        for (;;) {
          const event = await connection.next();
          if (event.method === "account/login/completed") { this.cached = undefined; break; }
        }
      } catch { /* login connection closed */ }
      finally { connection.close(); await connection.waitClosed(); if (this.login === connection) this.login = undefined; }
    })();
    return { verificationUrl: result.verificationUrl, userCode: result.userCode };
  }

  async logout(): Promise<void> {
    this.login?.close();
    this.login = undefined;
    const connection = new CodexConnection(this.binary, this.cwd);
    try { await connection.initialize(); await connection.request("account/logout"); this.cached = undefined; } finally { connection.close(); await connection.waitClosed(); }
  }
}

export function registerProviderRoutes(
  app: FastifyInstance,
  helpers: RouteHelpers,
  router: ProviderRouter,
  store: ProviderSettingsStore,
  codex: CodexAccountMonitor,
  pending?: PendingTurnStore,
  antigravity?: AntigravityAccountMonitor,
  agentCircuitsPath?: string,
): void {
  const readAntigravity = (force = false) =>
    antigravity?.read(force).catch(() => ({ installed: false, connected: false, checkedAt: null }))
      ?? Promise.resolve({ installed: false, connected: false, checkedAt: null });

  app.get("/api/ai", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const [codexData, antigravityData] = await Promise.all([
      codex.read().catch(() => ({ connected: false, checkedAt: null })),
      readAntigravity(),
    ]);
    return { ...router.snapshot(), codex: codexData, antigravity: antigravityData, pending: pending?.counts(), agents: agentProviderView(agentCircuitsPath) };
  });
  app.put("/api/ai/settings", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const normalized = parseProviderSettings(request.body);
    if (!normalized) return reply.code(400).send({ error: "invalid_settings" });
    const installed = new Set<ProviderId>(router.snapshot().providers.filter((provider) => provider.installed).map((provider) => provider.id));
    if (normalized.mode !== "automatic" && !installed.has(normalized.mode)) {
      return reply.code(409).send({ error: `${normalized.mode}_runtime_not_installed` });
    }
    if (normalized.mode !== "automatic" && !isProviderEnabled(normalized, normalized.mode)) {
      return reply.code(409).send({ error: "selected_runtime_disabled" });
    }
    if (!([...installed].some((id) => isProviderEnabled(normalized, id)))) {
      return reply.code(409).send({ error: "no_enabled_runtime" });
    }
    store.save(normalized);
    router.configure(normalized);
    return router.snapshot();
  });
  app.post("/api/ai/codex/connect", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    return codex.startLogin().catch(() => reply.code(503).send({ error: "codex_unavailable" }));
  });
  app.post("/api/ai/codex/disconnect", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    await codex.logout();
    return { connected: false };
  });
  app.post("/api/ai/refresh", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const [codexData, antigravityData] = await Promise.all([
      codex.read(true).catch(() => ({ connected: false, checkedAt: null })),
      readAntigravity(true),
    ]);
    return { codex: codexData, antigravity: antigravityData };
  });
}
