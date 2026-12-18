import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import type { FastifyInstance } from "fastify";
import type { RouteHelpers } from "../app.js";
import { ORIGINAL_ACCOUNT } from "./claude-accounts.js";

export interface PlanWindow { utilization: number; resetsAt?: string; checkedAt: string; stale?: boolean }
export interface PlanUsage {
  session?: PlanWindow;
  week?: PlanWindow;
  opusWeek?: PlanWindow;
  sonnetWeek?: PlanWindow;
  allowed?: boolean;
  checkedAt: string;
  stale?: boolean;
}

const STALE_MS = 15 * 60_000;
/** A plan read from the account is trusted this long before the next one is asked for. */
const FRESH_MS = 2 * 60_000;
const ASK_TIMEOUT_MS = 15_000;

/** What asking the account gives: each window as a share from 0 to 1. */
export interface PlanUsageReport {
  session?: { utilization: number; resetsAt?: string } | undefined;
  week?: { utilization: number; resetsAt?: string } | undefined;
  opusWeek?: { utilization: number; resetsAt?: string } | undefined;
  sonnetWeek?: { utilization: number; resetsAt?: string } | undefined;
}

/** Observes subscription usage events already emitted by the official Claude Agent SDK. */
export class PlanUsageMonitor {
  private current?: PlanUsage;
  constructor(private readonly path: string, private readonly now: () => Date = () => new Date(), private readonly allowOverage = false) {
    try {
      const stored = JSON.parse(readFileSync(path, "utf8")) as PlanUsage;
      if (typeof stored.checkedAt === "string" && (stored.session || stored.week || stored.opusWeek || stored.sonnetWeek || typeof stored.allowed === "boolean")) this.current = stored;
    } catch { /* no observation yet */ }
  }

  observe(info: SDKRateLimitInfo): void {
    const prior = this.current;
    const checkedAt = this.now().toISOString();
    const window = typeof info.utilization === "number" && Number.isFinite(info.utilization)
      ? { utilization: Math.max(0, Math.min(1, info.utilization)), ...(typeof info.resetsAt === "number" && Number.isFinite(info.resetsAt) && info.resetsAt > 0 ? { resetsAt: new Date(info.resetsAt * 1000).toISOString() } : {}), checkedAt }
      : undefined;
    const session = info.rateLimitType === "five_hour" && window ? window : prior?.session;
    const week = info.rateLimitType === "seven_day" && window ? window : prior?.week;
    const opusWeek = info.rateLimitType === "seven_day_opus" && window ? window : prior?.opusWeek;
    const sonnetWeek = info.rateLimitType === "seven_day_sonnet" && window ? window : prior?.sonnetWeek;
    const allowed = info.status === "rejected" || !this.allowOverage && (info.isUsingOverage || info.overageInUse) ? false : info.status === "allowed" || info.status === "allowed_warning" ? true : prior?.allowed;
    if (!session && !week && !opusWeek && !sonnetWeek && allowed === undefined) return;
    this.current = { ...(session ? { session } : {}), ...(week ? { week } : {}), ...(opusWeek ? { opusWeek } : {}), ...(sonnetWeek ? { sonnetWeek } : {}), ...(allowed !== undefined ? { allowed } : {}), checkedAt };
    const tmp = `${this.path}.tmp`;
    try { writeFileSync(tmp, JSON.stringify(this.current), { mode: 0o600 }); renameSync(tmp, this.path); }
    catch { /* usage visibility must not fail a model turn */ }
  }

  /**
   * Takes the plan as the account reports it now. Unlike an event seen in passing, it clears an old
   * «no quota» when no window is full any more, so a stale refusal cannot stay forever.
   */
  apply(report: PlanUsageReport): void {
    const checkedAt = this.now().toISOString();
    const window = (item: PlanUsageReport["session"]) => (item ? { ...item, utilization: Math.max(0, Math.min(1, item.utilization)), checkedAt } : undefined);
    const session = window(report.session);
    const week = window(report.week);
    const opusWeek = window(report.opusWeek);
    const sonnetWeek = window(report.sonnetWeek);
    const all = [session, week, opusWeek, sonnetWeek].filter((item): item is PlanWindow => item !== undefined);
    if (all.length === 0) return;
    const full = all.some((item) => item.utilization >= 1 && (!item.resetsAt || Date.parse(item.resetsAt) > this.now().getTime()));
    this.current = { ...(session ? { session } : {}), ...(week ? { week } : {}), ...(opusWeek ? { opusWeek } : {}), ...(sonnetWeek ? { sonnetWeek } : {}), allowed: !full, checkedAt };
    this.askedAt = this.now().getTime();
    const tmp = `${this.path}.tmp`;
    try { writeFileSync(tmp, JSON.stringify(this.current), { mode: 0o600 }); renameSync(tmp, this.path); }
    catch { /* usage visibility must not fail anything */ }
  }

  private askedAt = 0;
  private asking?: Promise<void>;

  /** Asks the account for the real numbers when what is known is old; never throws and never sends a model request. */
  async refresh(ask: (signal: AbortSignal) => Promise<PlanUsageReport | undefined>, force = false, timeoutMs = ASK_TIMEOUT_MS, log?: { info(object: object, message: string): void; warn(object: object, message: string): void }): Promise<void> {
    if (this.asking) return this.asking;
    if (!force && this.now().getTime() - this.askedAt < FRESH_MS) return;
    this.askedAt = this.now().getTime();
    this.asking = (async () => {
      const controller = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("timeout"));
        }, timeoutMs);
      });
      try {
        const report = await Promise.race([ask(controller.signal), timedOut]);
        if (report) this.apply(report);
        else log?.info({}, "plan usage: the account reports no plan limits");
      } catch (error) {
        log?.warn({ err: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "plan usage: could not ask the account");
      }
      finally { clearTimeout(timer); this.asking = undefined; }
    })();
    return this.asking;
  }

  read(): PlanUsage | undefined {
    if (!this.current) return undefined;
    const staleWindow = (window: PlanWindow | undefined) => window ? { ...window, ...(this.now().getTime() - Date.parse(window.checkedAt) > STALE_MS ? { stale: true } : {}) } : undefined;
    return { ...this.current, ...(this.current.session ? { session: staleWindow(this.current.session) } : {}), ...(this.current.week ? { week: staleWindow(this.current.week) } : {}), ...(this.current.opusWeek ? { opusWeek: staleWindow(this.current.opusWeek) } : {}), ...(this.current.sonnetWeek ? { sonnetWeek: staleWindow(this.current.sonnetWeek) } : {}), ...(this.now().getTime() - Date.parse(this.current.checkedAt) > STALE_MS ? { stale: true } : {}) };
  }
}

export type PlanUsageAsk = (signal: AbortSignal) => Promise<PlanUsageReport | undefined>;

/** One plan monitor per Claude account, each in its own file; the original account keeps the first one. */
export class AccountPlanUsage {
  private readonly monitors = new Map<string, PlanUsageMonitor>();

  constructor(private readonly dataDir: string, private readonly allowOverage = false, private readonly now: () => Date = () => new Date()) {}

  for(account: string): PlanUsageMonitor {
    let monitor = this.monitors.get(account);
    if (!monitor) {
      monitor = new PlanUsageMonitor(this.path(account), this.now, this.allowOverage);
      this.monitors.set(account, monitor);
    }
    return monitor;
  }

  /** Drops what was read about an account the owner unlinked. */
  forget(account: string): void {
    if (account === ORIGINAL_ACCOUNT) return;
    this.monitors.delete(account);
    rmSync(this.path(account), { force: true });
  }

  private path(account: string): string {
    return join(this.dataDir, account === ORIGINAL_ACCOUNT ? "claude-usage.json" : `claude-usage-${account}.json`);
  }
}

/** The plan of the account in use. Refresh never sends a model request; it returns the last officially observed event. */
export function registerUsageRoutes(app: FastifyInstance, helpers: RouteHelpers, current: () => { monitor: PlanUsageMonitor; ask?: PlanUsageAsk }): void {
  const answer = async (force: boolean) => {
    const { monitor, ask } = current();
    if (ask) await monitor.refresh(ask, force, undefined, app.log);
    return monitor.read();
  };
  app.get("/api/usage", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const usage = await answer(false);
    return usage ? reply.send(usage) : reply.code(503).send({ error: "unavailable" });
  });
  app.post("/api/usage/refresh", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const usage = await answer(true);
    return usage ? reply.send(usage) : reply.code(503).send({ error: "unavailable" });
  });
}
