import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import { CodexConnection } from "./codex-runtime.js";
import type { ProviderRouter, ProviderSettings, RouterState } from "./provider-router.js";
import type { PendingTurnStore } from "../conversation/pending-turn-store.js";

const Settings = z.object({ mode: z.enum(["automatic", "claude", "codex"]), primary: z.enum(["claude", "codex"]), claudeEnabled: z.boolean(), codexEnabled: z.boolean() });

export class ProviderSettingsStore {
  private current: ProviderSettings;
  constructor(private readonly path: string, private readonly mirrorPath?: string) {
    const defaults: ProviderSettings = { mode: "automatic", primary: "claude", claudeEnabled: true, codexEnabled: false };
    try { this.current = Settings.parse(JSON.parse(readFileSync(path, "utf8"))); } catch { this.current = defaults; }
    if (mirrorPath) this.writeMirror(this.current);
  }
  get(): ProviderSettings { return { ...this.current }; }
  save(settings: ProviderSettings): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(settings), { mode: 0o600 });
    renameSync(tmp, this.path);
    this.writeMirror(settings);
    this.current = settings;
  }

  private writeMirror(settings: ProviderSettings): void {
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

export function registerProviderRoutes(app: FastifyInstance, helpers: RouteHelpers, router: ProviderRouter, store: ProviderSettingsStore, codex: CodexAccountMonitor, pending?: PendingTurnStore): void {
  app.get("/api/ai", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    return { ...router.snapshot(), codex: await codex.read().catch(() => ({ connected: false, checkedAt: null })), pending: pending?.counts() };
  });
  app.put("/api/ai/settings", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const parsed = Settings.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_settings" });
    const installed = new Set(router.snapshot().providers.filter((provider) => provider.installed).map((provider) => provider.id));
    if (parsed.data.mode === "codex" && !installed.has("codex")) return reply.code(409).send({ error: "codex_runtime_not_installed" });
    if (parsed.data.mode === "claude" && !installed.has("claude")) return reply.code(409).send({ error: "claude_runtime_not_installed" });
    if (parsed.data.mode === "codex" && !parsed.data.codexEnabled || parsed.data.mode === "claude" && !parsed.data.claudeEnabled) return reply.code(409).send({ error: "selected_runtime_disabled" });
    if (!([...installed].some((id) => id === "claude" ? parsed.data.claudeEnabled : parsed.data.codexEnabled))) return reply.code(409).send({ error: "no_enabled_runtime" });
    store.save(parsed.data);
    router.configure(parsed.data);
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
    return { codex: await codex.read(true).catch(() => ({ connected: false, checkedAt: null })) };
  });
}
