import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { AgentBackend, AgentRunRequest, AgentRunResult } from "./agent-backend.js";
import { AgentProviderRouter, readAgentProviderSettings } from "./agent-provider-router.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function setup(settings = { mode: "automatic", primary: "claude", claudeEnabled: true, codexEnabled: true }) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-agent-router-"));
  dirs.push(dir);
  const settingsPath = join(dir, "settings.json");
  const statePath = join(dir, "state.json");
  writeFileSync(settingsPath, JSON.stringify(settings));
  return { dir, settingsPath, statePath };
}

function request(dir: string, resumeSessionId?: string): AgentRunRequest {
  return { role: "planner", taskId: "t1", prompt: "Make a plan", dirs: { cwd: dir, readable: [], forbiddenRoot: dir }, outputSchema: z.object({ answer: z.string() }), resumeSessionId, signal: new AbortController().signal };
}

function backend(name: string, result: AgentRunResult, calls: AgentRunRequest[]): AgentBackend {
  return { name, runsCommands: true, async run(value) { calls.push(value); return result; } };
}

describe("AgentProviderRouter", () => {
  it("rejects malformed mirrored provider toggles instead of treating strings as enabled", () => {
    const paths = setup();
    writeFileSync(paths.settingsPath, JSON.stringify({ mode: "automatic", primary: "codex", claudeEnabled: true, codexEnabled: "false" }));
    expect(readAgentProviderSettings(paths.settingsPath)).toEqual({
      mode: "automatic",
      primary: "claude",
      claudeEnabled: true,
      codexEnabled: false,
      antigravityEnabled: false,
      antigravityFamily: "auto",
      fallbackOrder: ["claude", "codex", "antigravity"],
      creationOrder: ["claude", "codex", "antigravity"],
    });
  });

  it("waits for the first provider back, not the last one tried, when every provider fails", async () => {
    const paths = setup();
    const calls: string[] = [];
    const limited = (name: string, retryAfterMs: number): AgentBackend => ({ name, runsCommands: true, async run() { calls.push(name); return { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "limit", retryAfterMs } }; } });
    const router = new AgentProviderRouter({ claude: limited("claude", 30 * 60_000), codex: limited("codex", 48 * 3_600_000) }, paths.settingsPath, paths.statePath, () => 1_000);
    const result = await router.run(request(paths.dir));
    expect(calls).toEqual(["claude", "codex"]);
    expect(result.error).toMatchObject({ code: "usage_limit", retryAfterMs: 30 * 60_000 });
  });

  it("follows the creation order even when conversation prefers Codex", async () => {
    const paths = setup();
    writeFileSync(paths.settingsPath, JSON.stringify({ mode: "automatic", primary: "codex", fallbackOrder: ["codex", "claude"], creationOrder: ["claude", "codex"], claudeEnabled: true, codexEnabled: true }));
    const claudeCalls: AgentRunRequest[] = [];
    const codexCalls: AgentRunRequest[] = [];
    const claude = backend("claude", { costUsd: 0, turns: 1, models: [], sessionId: "c1", output: { answer: "ok" } }, claudeCalls);
    const codex = backend("codex", { costUsd: 0, turns: 1, models: [], sessionId: "x1", output: { answer: "ok" } }, codexCalls);
    await new AgentProviderRouter({ claude, codex }, paths.settingsPath, paths.statePath, () => 1_000).run(request(paths.dir));
    expect(claudeCalls).toHaveLength(1);
    expect(codexCalls).toHaveLength(0);
  });

  it("continues a quota-limited Claude phase with a seeded Codex phase and persists cooldown", async () => {
    const paths = setup();
    const claudeCalls: AgentRunRequest[] = [];
    const codexCalls: AgentRunRequest[] = [];
    const claude = backend("claude", { costUsd: 0, turns: 1, models: [], sessionId: "claude-old", error: { code: "usage_limit", message: "limit" } }, claudeCalls);
    const codex = backend("codex", { costUsd: 0, turns: 1, models: ["codex-default"], sessionId: "thread-1", output: { answer: "ok" } }, codexCalls);
    const router = new AgentProviderRouter({ claude, codex }, paths.settingsPath, paths.statePath, () => 1_000);
    const result = await router.run(request(paths.dir, "claude-session"));
    expect(result).toMatchObject({ sessionId: "codex:thread-1", output: { answer: "ok" } });
    expect(codexCalls[0]?.resumeSessionId).toBeUndefined();
    expect(codexCalls[0]?.prompt).toContain("Estado Git:");
    expect(JSON.parse(readFileSync(paths.statePath, "utf8"))).toMatchObject({ claude: { lastError: "usage_limit" } });
    const restarted = new AgentProviderRouter({ claude, codex }, paths.settingsPath, paths.statePath, () => 2_000);
    await restarted.run(request(paths.dir, "codex:thread-1"));
    expect(claudeCalls).toHaveLength(1);
    expect(codexCalls[1]?.resumeSessionId).toBe("thread-1");
  });

  it("does not replay internal failures on the other coding provider", async () => {
    const paths = setup();
    const codexCalls: AgentRunRequest[] = [];
    const router = new AgentProviderRouter({ claude: backend("claude", { costUsd: 0, turns: 1, models: [], error: { code: "internal", message: "bug" } }, []), codex: backend("codex", { costUsd: 0, turns: 1, models: [], output: { answer: "ok" } }, codexCalls) }, paths.settingsPath, paths.statePath);
    expect((await router.run(request(paths.dir))).error?.code).toBe("internal");
    expect(codexCalls).toHaveLength(0);
  });

  it("does not run repository fsmonitor helpers while preparing a provider handoff", async () => {
    const paths = setup();
    expect(spawnSync("git", ["init", "-q"], { cwd: paths.dir }).status).toBe(0);
    const helper = join(paths.dir, "unsafe-helper");
    const marker = join(paths.dir, "helper-ran");
    writeFileSync(helper, `#!/bin/sh\ntouch '${marker}'\nexit 0\n`, { mode: 0o700 });
    expect(spawnSync("git", ["config", "core.fsmonitor", helper], { cwd: paths.dir }).status).toBe(0);
    const codexCalls: AgentRunRequest[] = [];
    const router = new AgentProviderRouter({
      claude: backend("claude", { costUsd: 0, turns: 1, models: [], error: { code: "usage_limit", message: "limit" } }, []),
      codex: backend("codex", { costUsd: 0, turns: 1, models: [], output: { answer: "ok" } }, codexCalls),
    }, paths.settingsPath, paths.statePath);
    expect((await router.run(request(paths.dir))).output).toEqual({ answer: "ok" });
    expect(codexCalls[0]?.prompt).toContain("Estado Git:");
    expect(spawnSync("test", ["-e", marker]).status).toBe(1);
  });

  it("seeds a handoff when the previous provider is skipped by a persisted cooldown", async () => {
    const paths = setup();
    writeFileSync(paths.statePath, JSON.stringify({ claude: { retryAt: 100_000, lastError: "usage_limit" }, codex: { retryAt: 0 } }));
    const codexCalls: AgentRunRequest[] = [];
    const router = new AgentProviderRouter({
      claude: backend("claude", { costUsd: 0, turns: 1, models: [], output: { answer: "wrong provider" } }, []),
      codex: backend("codex", { costUsd: 0, turns: 1, models: [], output: { answer: "ok" } }, codexCalls),
    }, paths.settingsPath, paths.statePath, () => 1_000);
    expect((await router.run(request(paths.dir, "claude-session"))).output).toEqual({ answer: "ok" });
    expect(codexCalls[0]?.resumeSessionId).toBeUndefined();
    expect(codexCalls[0]?.prompt).toContain("Transferencia verificada de JARVIS: claude");
  });

  it("fails over across Claude, Codex, and Antigravity preserving antigravity session prefixes", async () => {
    const paths = setup();
    writeFileSync(paths.settingsPath, JSON.stringify({
      mode: "automatic",
      primary: "claude",
      claudeEnabled: true,
      codexEnabled: true,
      antigravityEnabled: true,
      antigravityFamily: "auto",
      fallbackOrder: ["claude", "codex", "antigravity"],
    }));
    const agyCalls: AgentRunRequest[] = [];
    const router = new AgentProviderRouter(
      {
        claude: backend("claude", { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "limit" } }, []),
        codex: backend("codex", { costUsd: 0, turns: 0, models: [], error: { code: "usage_limit", message: "limit" } }, []),
        antigravity: backend("antigravity", { costUsd: 0, turns: 1, models: ["gemini-4-neon-medium"], sessionId: "agy-sess-1", output: { answer: "from-agy" } }, agyCalls),
      },
      paths.settingsPath,
      paths.statePath,
      () => 1_000,
    );
    const first = await router.run(request(paths.dir, "codex:old-thread"));
    expect(first).toMatchObject({ sessionId: "antigravity:agy-sess-1", output: { answer: "from-agy" } });
    expect(agyCalls[0]?.resumeSessionId).toBeUndefined();
    expect(agyCalls[0]?.prompt).toContain("Estado Git:");
    const second = await router.run(request(paths.dir, "antigravity:agy-sess-1"));
    expect(second).toMatchObject({ sessionId: "antigravity:agy-sess-1" });
    expect(agyCalls[1]?.resumeSessionId).toBe("agy-sess-1");
  });
});
