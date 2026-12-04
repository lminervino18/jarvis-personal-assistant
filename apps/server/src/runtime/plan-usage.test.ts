import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PlanUsageMonitor } from "./plan-usage.js";

describe("passive Claude subscription usage", () => {
  it("merges official SDK window events and persists only observed values", () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-claude-usage-"));
    try {
      const path = join(dir, "usage.json");
      const now = new Date("2026-11-28T06:30:00Z");
      const monitor = new PlanUsageMonitor(path, () => now);
      expect(monitor.read()).toBeUndefined();
      monitor.observe({ status: "allowed", rateLimitType: "five_hour", utilization: 0.45, resetsAt: 1_795_858_800 });
      expect(monitor.read()).toEqual({ session: { utilization: 0.45, resetsAt: "2026-11-28T09:40:00.000Z", checkedAt: now.toISOString() }, allowed: true, checkedAt: now.toISOString() });
      expect(monitor.read()).not.toHaveProperty("week");
      monitor.observe({ status: "allowed_warning", rateLimitType: "seven_day", utilization: 0.74, resetsAt: 1_796_018_400 });
      monitor.observe({ status: "allowed", rateLimitType: "seven_day_opus", utilization: 0.8 });
      monitor.observe({ status: "allowed", rateLimitType: "seven_day_sonnet", utilization: 0.25 });
      expect(new PlanUsageMonitor(path, () => now).read()).toMatchObject({ session: { utilization: 0.45 }, week: { utilization: 0.74 } });
      expect(monitor.read()).toMatchObject({ opusWeek: { utilization: 0.8 }, sonnetWeek: { utilization: 0.25 } });
      expect(statSync(path).mode & 0o777).toBe(0o600);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("marks a persisted observation stale and never invents a missing reset", () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-claude-usage-stale-"));
    try {
      const path = join(dir, "usage.json");
      let now = new Date("2026-11-28T06:30:00Z");
      const monitor = new PlanUsageMonitor(path, () => now);
      monitor.observe({ status: "rejected", rateLimitType: "five_hour", utilization: 1 });
      expect(monitor.read()).toMatchObject({ allowed: false, session: { utilization: 1 } });
      expect(monitor.read()?.session).not.toHaveProperty("resetsAt");
      now = new Date(now.getTime() + 16 * 60_000);
      expect(new PlanUsageMonitor(path, () => now).read()?.stale).toBe(true);
      expect(new PlanUsageMonitor(path, () => now).read()?.session?.stale).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("marks Claude unavailable when only disabled paid overage remains", () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-claude-overage-"));
    try {
      const info = { status: "allowed" as const, isUsingOverage: true };
      const blocked = new PlanUsageMonitor(join(dir, "blocked.json"));
      blocked.observe(info);
      expect(blocked.read()?.allowed).toBe(false);
      const enabled = new PlanUsageMonitor(join(dir, "enabled.json"), () => new Date(), true);
      enabled.observe(info);
      expect(enabled.read()?.allowed).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
