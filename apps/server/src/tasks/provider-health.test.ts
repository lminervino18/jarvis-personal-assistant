import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentProviderHealth, readProviderCircuits } from "./provider-health.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function file(): string {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-provider-health-"));
  dirs.push(dir);
  return join(dir, "state.json");
}

describe("AgentProviderHealth", () => {
  it("skips a provider until its cooldown ends, by the kind of failure", () => {
    let now = 1_000;
    const health = new AgentProviderHealth(file(), () => now);
    health.failed("claude", "auth");
    health.failed("codex", "usage_limit", 90_000);
    health.failed("antigravity", "unavailable");
    expect(["claude", "codex", "antigravity"].map((id) => health.usable(id as "claude"))).toEqual([false, false, false]);
    now += 60_000;
    expect(health.usable("antigravity")).toBe(true);
    expect(health.usable("claude")).toBe(false);
    now += 4 * 60_000;
    expect(health.usable("claude")).toBe(true);
  });

  it("tells when the first skipped provider comes back, and nothing while one is usable", () => {
    const health = new AgentProviderHealth(file(), () => 0);
    expect(health.nextRetryAt(["claude", "codex"])).toBeUndefined();
    health.failed("claude", "usage_limit", 50_000);
    expect(health.nextRetryAt(["claude", "codex"])).toBeUndefined();
    health.failed("codex", "usage_limit", 20_000);
    expect(health.nextRetryAt(["claude", "codex"])).toBe(20_000);
  });

  it("survives a restart and clears a provider once it works again", () => {
    const path = file();
    new AgentProviderHealth(path, () => 0).failed("codex", "auth");
    expect(readProviderCircuits(path).codex).toEqual({ retryAt: 300_000, lastError: "auth" });
    const restarted = new AgentProviderHealth(path, () => 10);
    expect(restarted.usable("codex")).toBe(false);
    restarted.succeeded("codex");
    expect(readProviderCircuits(path).codex).toEqual({ retryAt: 0 });
  });
});
