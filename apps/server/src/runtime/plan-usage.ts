import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import type { FastifyInstance } from "fastify";
import type { RouteHelpers } from "../app.js";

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

  read(): PlanUsage | undefined {
    if (!this.current) return undefined;
    const staleWindow = (window: PlanWindow | undefined) => window ? { ...window, ...(this.now().getTime() - Date.parse(window.checkedAt) > STALE_MS ? { stale: true } : {}) } : undefined;
    return { ...this.current, ...(this.current.session ? { session: staleWindow(this.current.session) } : {}), ...(this.current.week ? { week: staleWindow(this.current.week) } : {}), ...(this.current.opusWeek ? { opusWeek: staleWindow(this.current.opusWeek) } : {}), ...(this.current.sonnetWeek ? { sonnetWeek: staleWindow(this.current.sonnetWeek) } : {}), ...(this.now().getTime() - Date.parse(this.current.checkedAt) > STALE_MS ? { stale: true } : {}) };
  }
}

/** Refresh never sends a model request; it returns the last officially observed event. */
export function registerUsageRoutes(app: FastifyInstance, helpers: RouteHelpers, monitor: PlanUsageMonitor): void {
  app.get("/api/usage", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const usage = monitor.read();
    return usage ? reply.send(usage) : reply.code(503).send({ error: "unavailable" });
  });
  app.post("/api/usage/refresh", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const usage = monitor.read();
    return usage ? reply.send(usage) : reply.code(503).send({ error: "unavailable" });
  });
}
