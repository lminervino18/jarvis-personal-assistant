import { describe, expect, it } from "vitest";
import type { ModelRuntime, RuntimeEvent, RuntimeTurnInput } from "@jarvis/contracts";
import { MODEL_PROVIDERS } from "@jarvis/contracts";
import { enabledProviders, parseProviderSettings, prefixSessionId, ProviderRouter, sessionOwner, stripSessionPrefix } from "./provider-router.js";
import { CodexRuntime } from "./codex-runtime.js";
import { AntigravityAccountMonitor, AntigravityRuntime } from "./antigravity-runtime.js";
import { providerCheckpoint } from "./provider-checkpoint.js";
import { openMigratedDatabase } from "../db/database.js";
import { toolsByName } from "../tools/index.js";
import { runTool } from "../tools/runner.js";
import { createCodexTurnTools } from "../tools/mcp-server.js";
import type { ToolContext } from "../tools/types.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const input = (resumeSessionId?: string): RuntimeTurnInput => ({ conversationId: "c1", turnId: "t1", text: "hola", replyMode: "text", signal: new AbortController().signal, resumeSessionId });
const runtime = (events: RuntimeEvent[], calls: RuntimeTurnInput[]): ModelRuntime => ({ name: "fixture", async *runTurn(value) { calls.push(value); yield* events; } });
const settings = { mode: "automatic" as const, primary: "claude" as const, claudeEnabled: true, codexEnabled: true };

describe("ProviderRouter", () => {
  it("keeps Claude as the default primary", async () => {
    const claudeCalls: RuntimeTurnInput[] = [];
    const codexCalls: RuntimeTurnInput[] = [];
    const router = new ProviderRouter({ claude: runtime([{ type: "result", sessionId: "s1", text: "ok", durationMs: 1, numTurns: 1, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 1 } }], claudeCalls), codex: runtime([], codexCalls) }, () => "history", settings);
    const events: RuntimeEvent[] = [];
    for await (const event of router.runTurn(input())) events.push(event);
    expect(claudeCalls).toHaveLength(1);
    expect(codexCalls).toHaveLength(0);
    expect(events.find((event) => event.type === "result")).toMatchObject({ sessionId: "s1" });
  });

  it("fails over quota before visible effects and seeds Codex from JARVIS history", async () => {
    const codexCalls: RuntimeTurnInput[] = [];
    const router = new ProviderRouter({ claude: runtime([{ type: "error", code: "quota_exceeded", message: "limit", retryAfterMs: 60_000 }], []), codex: runtime([{ type: "session", sessionId: "thread1", model: "test", tools: [], mcpServers: [], authSource: "chatgpt" }, { type: "text_delta", text: "seguimos" }, { type: "result", sessionId: "thread1", text: "seguimos", durationMs: 1, numTurns: 1, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 0 } }], codexCalls) }, () => "prior verified context", settings);
    const events: RuntimeEvent[] = [];
    for await (const event of router.runTurn(input("claude-session"))) events.push(event);
    expect(codexCalls[0]).toMatchObject({ resumeSessionId: undefined, seedContext: "prior verified context" });
    expect(events.find((event) => event.type === "session")).toMatchObject({ sessionId: "codex:thread1" });
    expect(router.snapshot().switches).toBe(1);
  });

  it("counts a successful failover once when Claude was already active", async () => {
    const result: RuntimeEvent = { type: "result", sessionId: "thread", text: "seguimos", durationMs: 1, numTurns: 1, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 0 } };
    const router = new ProviderRouter({ claude: runtime([{ type: "error", code: "quota_exceeded", message: "limit" }], []), codex: runtime([result], []) }, () => "history", settings, () => 1_000, { switches: 0, active: "claude", health: { claude: { retryAt: 0, turns: 1, totalMs: 1 }, codex: { retryAt: 0, turns: 0, totalMs: 0 } }, history: [] });
    const events: RuntimeEvent[] = [];
    for await (const event of router.runTurn(input())) events.push(event);
    expect(events.at(-1)).toMatchObject({ type: "result", sessionId: "codex:thread" });
    expect(router.snapshot().switches).toBe(1);
    expect(router.snapshot().lastSwitch).toMatchObject({ from: "claude", to: "codex", reason: "quota_exceeded" });
  });

  it("announces a recovered primary only once after a verified successful turn", async () => {
    const result: RuntimeEvent = { type: "result", sessionId: "claude-session", text: "listo", durationMs: 1, numTurns: 1, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 0 } };
    const router = new ProviderRouter({ claude: runtime([result], []), codex: runtime([], []) }, () => "history", settings, () => 1_000, { switches: 1, active: "codex", health: { claude: { retryAt: 0, lastError: "quota_exceeded", turns: 0, totalMs: 0 }, codex: { retryAt: 0, turns: 1, totalMs: 1 } }, history: [] });
    const first: RuntimeEvent[] = [];
    for await (const event of router.runTurn(input())) first.push(event);
    expect(first.filter((event) => event.type === "provider_recovered")).toEqual([{ type: "provider_recovered", provider: "claude" }]);
    const second: RuntimeEvent[] = [];
    for await (const event of router.runTurn(input())) second.push(event);
    expect(second.some((event) => event.type === "provider_recovered")).toBe(false);
  });

  it("never replays a turn after a tool call", async () => {
    const codexCalls: RuntimeTurnInput[] = [];
    const router = new ProviderRouter({ claude: runtime([{ type: "tool_start", toolUseId: "x", name: "send" }, { type: "error", code: "quota_exceeded", message: "limit" }], []), codex: runtime([], codexCalls) }, () => "history", settings);
    const events: RuntimeEvent[] = [];
    for await (const event of router.runTurn(input())) events.push(event);
    expect(codexCalls).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({ type: "error", code: "quota_exceeded" });
  });

  it("continues after a verified completed write without repeating the effect", async () => {
    const codexCalls: RuntimeTurnInput[] = [];
    const router = new ProviderRouter({
      claude: runtime([
        { type: "tool_start", toolUseId: "effect-1", name: "mcp__jarvis__memory_update" },
        { type: "tool_end", toolUseId: "effect-1", name: "mcp__jarvis__memory_update", isError: false },
        { type: "error", code: "quota_exceeded", message: "limit" },
      ], []),
      codex: runtime([{ type: "result", sessionId: "thread", text: "Ya lo guardé.", durationMs: 1, numTurns: 1, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 0 } }], codexCalls),
    }, () => "history", settings, Date.now, undefined, undefined, () => "Checkpoint: memory_update completada");
    const events: RuntimeEvent[] = [];
    for await (const event of router.runTurn(input())) events.push(event);
    expect(codexCalls).toHaveLength(1);
    expect(codexCalls[0]?.seedContext).toContain("Checkpoint: memory_update completada");
    expect(codexCalls[0]?.text).toContain("no repitas efectos");
    expect(events.at(-1)).toMatchObject({ type: "result", sessionId: "codex:thread" });
  });

  it("does not switch after a write if no verified checkpoint exists", async () => {
    const codexCalls: RuntimeTurnInput[] = [];
    const router = new ProviderRouter({ claude: runtime([{ type: "tool_start", toolUseId: "effect-1", name: "memory_update" }, { type: "tool_end", toolUseId: "effect-1", name: "memory_update", isError: false }, { type: "error", code: "quota_exceeded", message: "limit" }], []), codex: runtime([], codexCalls) }, () => "history", settings);
    const events: RuntimeEvent[] = [];
    for await (const event of router.runTurn(input())) events.push(event);
    expect(codexCalls).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({ type: "error", code: "quota_exceeded" });
  });

  it("continues across models with exactly one persisted JARVIS write", async () => {
    const db = openMigratedDatabase(":memory:");
    try {
      const now = new Date().toISOString();
      db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)").run("c1", now, now);
      const ctx: ToolContext = { services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [] }, conversationId: "c1", turnId: "t1", now: () => new Date(), security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true }, emitCard: () => {}, emitPlayerCommand: () => {} };
      const definition = toolsByName.get("memory_update")!;
      const args = { content: "Prefiere mate sin azúcar", category: "preference" };
      let codexSawCheckpoint = false;
      const claude: ModelRuntime = { name: "claude", async *runTurn() {
        yield { type: "tool_start", toolUseId: "write-1", name: "mcp__jarvis__memory_update" };
        expect((await runTool(ctx, definition, args)).ok).toBe(true);
        yield { type: "tool_end", toolUseId: "write-1", name: "mcp__jarvis__memory_update", isError: false };
        yield { type: "error", code: "quota_exceeded", message: "exhausted" };
      } };
      const codex: ModelRuntime = { name: "codex", async *runTurn(value) {
        codexSawCheckpoint = value.seedContext?.includes("memory_update") === true;
        expect((await runTool(ctx, definition, args)).ok).toBe(true);
        yield { type: "result", sessionId: "codex-thread", text: "Lo recordé.", durationMs: 1, numTurns: 1, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 0 } };
      } };
      const router = new ProviderRouter({ claude, codex }, () => "history", settings, Date.now, undefined, undefined, (turnId) => providerCheckpoint(db, turnId));
      const events: RuntimeEvent[] = [];
      for await (const event of router.runTurn(input())) events.push(event);
      expect(codexSawCheckpoint).toBe(true);
      expect(events.at(-1)).toMatchObject({ type: "result", sessionId: "codex:codex-thread" });
      expect(db.prepare("SELECT count(*) AS n FROM memories").get()).toEqual({ n: 1 });
    } finally { db.close(); }
  });

  it("continues a text-only partial reply without replaying its emitted prefix", async () => {
    const codexCalls: RuntimeTurnInput[] = [];
    const router = new ProviderRouter({
      claude: runtime([{ type: "text_delta", text: "Hola, " }, { type: "error", code: "quota_exceeded", message: "limit" }], []),
      codex: runtime([{ type: "text_delta", text: "Hola, seguimos." }, { type: "result", sessionId: "thread", text: "Hola, seguimos.", durationMs: 1, numTurns: 1, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 0 } }], codexCalls),
    }, () => "history", settings);
    const events: RuntimeEvent[] = [];
    for await (const event of router.runTurn(input())) events.push(event);
    expect(codexCalls[0]?.text).toContain("Hola, ");
    expect(events.filter((event) => event.type === "text_delta").map((event) => event.text).join("")).toBe("Hola, seguimos.");
    expect(events.find((event) => event.type === "result")).toMatchObject({ text: "Hola, seguimos.", sessionId: "codex:thread" });
    expect(events.find((event) => event.type === "error")).toBeUndefined();
  });

  it("does not switch for JARVIS internal errors", async () => {
    const codexCalls: RuntimeTurnInput[] = [];
    const router = new ProviderRouter({ claude: runtime([{ type: "error", code: "internal", message: "tool bug" }], []), codex: runtime([], codexCalls) }, () => "history", settings);
    for await (const _event of router.runTurn(input())) { /* consume */ }
    expect(codexCalls).toHaveLength(0);
  });

  it("honors Solo Codex without invoking Claude", async () => {
    const claudeCalls: RuntimeTurnInput[] = [];
    const codexCalls: RuntimeTurnInput[] = [];
    const router = new ProviderRouter({ claude: runtime([], claudeCalls), codex: runtime([{ type: "result", sessionId: "thread1", text: "ok", durationMs: 1, numTurns: 1, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 0 } }], codexCalls) }, () => "history", { ...settings, mode: "codex" });
    for await (const _event of router.runTurn(input())) { /* consume */ }
    expect(claudeCalls).toHaveLength(0);
    expect(codexCalls).toHaveLength(1);
  });

  it("persists quota cooldown and avoids hammering the exhausted provider after restart", async () => {
    const claudeCalls: RuntimeTurnInput[] = [];
    const codexCalls: RuntimeTurnInput[] = [];
    let saved: ReturnType<ProviderRouter["state"]> | undefined;
    const providers = { claude: runtime([{ type: "error", code: "quota_exceeded", message: "limit", retryAfterMs: 60_000 }], claudeCalls), codex: runtime([{ type: "result", sessionId: "thr", text: "ok", durationMs: 1, numTurns: 1, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 0 } }], codexCalls) };
    const first = new ProviderRouter(providers, () => "history", settings, () => 1_000_000, undefined, (state) => { saved = state; });
    for await (const _event of first.runTurn(input())) { /* consume */ }
    const restarted = new ProviderRouter(providers, () => "history", settings, () => 1_001_000, saved);
    for await (const _event of restarted.runTurn(input())) { /* consume */ }
    expect(claudeCalls).toHaveLength(1);
    expect(codexCalls).toHaveLength(2);
    expect(restarted.snapshot().switches).toBe(1);
  });

  it("routes attachments to the configured primary when both providers support them", async () => {
    const claudeCalls: RuntimeTurnInput[] = [];
    const codexCalls: RuntimeTurnInput[] = [];
    const router = new ProviderRouter({ claude: runtime([], claudeCalls), codex: runtime([{ type: "result", sessionId: "s1", text: "ok", durationMs: 1, numTurns: 1, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 0 } }], codexCalls) }, () => "history", { ...settings, primary: "codex" });
    for await (const _event of router.runTurn({ ...input(), files: [{ mediaType: "image/png", data: "aGVsbG8=" }] })) { /* consume */ }
    expect(claudeCalls).toHaveLength(0);
    expect(codexCalls).toHaveLength(1);
  });

  it("reports unavailability when attachment-capable providers are not installed", async () => {
    const router = new ProviderRouter({}, () => "history", { ...settings, mode: "codex" });
    const events: RuntimeEvent[] = [];
    for await (const event of router.runTurn({ ...input(), files: [{ mediaType: "image/png", data: "aGVsbG8=" }] })) events.push(event);
    expect(events).toEqual([{ type: "error", code: "internal", message: "No enabled AI provider can process attachments" }]);
  });

  it("reports both exhausted subscriptions as quota and retries when the first one is back", async () => {
    const router = new ProviderRouter({ claude: runtime([], []), codex: runtime([], []) }, () => "history", settings, () => 1_000, { switches: 1, health: { claude: { retryAt: 31_000, lastError: "quota_exceeded", turns: 1, totalMs: 1 }, codex: { retryAt: 91_000, lastError: "quota_exceeded", turns: 1, totalMs: 1 } }, history: [] });
    const events: RuntimeEvent[] = [];
    for await (const event of router.runTurn(input())) events.push(event);
    expect(events).toEqual([{ type: "error", code: "quota_exceeded", message: "All enabled AI providers have exhausted quota", retryAfterMs: 30_000 }]);
  });

  it("waits for the first provider back, not the last one tried, when all of them run out in one turn", async () => {
    const router = new ProviderRouter({
      claude: runtime([{ type: "error", code: "quota_exceeded", message: "5 h", retryAfterMs: 30 * 60_000 }], []),
      codex: runtime([{ type: "error", code: "quota_exceeded", message: "week", retryAfterMs: 48 * 3_600_000 }], []),
    }, () => "history", settings, () => 1_000);
    const events: RuntimeEvent[] = [];
    for await (const event of router.runTurn(input())) events.push(event);
    expect(events.at(-1)).toEqual({ type: "error", code: "quota_exceeded", message: "All enabled AI providers have exhausted quota", retryAfterMs: 30 * 60_000 });
  });

  it("sends creation completions to the creation order and the rest to the conversation order", async () => {
    const used: string[] = [];
    const completer = (name: string): ModelRuntime => ({ name, async *runTurn() {}, async complete() { used.push(name); return name; } });
    const split = { ...settings, primary: "codex" as const, fallbackOrder: ["codex" as const, "claude" as const], creationOrder: ["claude" as const, "codex" as const] };
    const router = new ProviderRouter({ claude: completer("claude"), codex: completer("codex") }, () => undefined, split, () => 1_000);
    await router.complete({ system: "s", prompt: "página", role: "completion" }, new AbortController().signal);
    await router.complete({ system: "s", prompt: "resumen", role: "fast" }, new AbortController().signal);
    await router.complete({ system: "s", prompt: "whatsapp", role: "chat" }, new AbortController().signal);
    expect(used).toEqual(["claude", "codex", "codex"]);
  });

  it("summarizes with Codex when Claude is in cooldown", async () => {
    let codexCalls = 0;
    const codex: ModelRuntime = { name: "fixture", async *runTurn() { /* not used */ }, async complete(request) { codexCalls++; expect(request.system).toContain("Resumís conversaciones"); return "resumen"; } };
    const router = new ProviderRouter({ codex }, () => "history", settings, () => 1_000, { switches: 0, health: { claude: { retryAt: 2_000, turns: 0, totalMs: 0 }, codex: { retryAt: 0, turns: 0, totalMs: 0 } }, history: [] });
    expect(await router.summarize("historial", new AbortController().signal)).toBe("resumen");
    expect(codexCalls).toBe(1);
  });

  it("fails over a summary only for a classified provider failure", async () => {
    let codexCalls = 0;
    const claude: ModelRuntime = { name: "claude", async *runTurn() {}, async summarize() { throw Object.assign(new Error("usage_limit"), { retryAfterMs: 90_000 }); } };
    const codex: ModelRuntime = { name: "codex", async *runTurn() {}, async complete() { codexCalls++; return "resumen"; } };
    const router = new ProviderRouter({ claude, codex }, () => "history", settings, () => 1_000);
    expect(await router.summarize("historial", new AbortController().signal)).toBe("resumen");
    expect(codexCalls).toBe(1);
    expect(router.snapshot().providers.find((provider) => provider.id === "claude")?.retryAt).toBe(new Date(91_000).toISOString());
  });

  it("does not hide an internal summary error by switching providers", async () => {
    let codexCalls = 0;
    const error = new Error("broken JARVIS summary state");
    const claude: ModelRuntime = { name: "claude", async *runTurn() {}, async summarize() { throw error; } };
    const codex: ModelRuntime = { name: "codex", async *runTurn() {}, async complete() { codexCalls++; return "wrong"; } };
    const router = new ProviderRouter({ claude, codex }, () => "history", settings);
    await expect(router.summarize("historial", new AbortController().signal)).rejects.toBe(error);
    expect(codexCalls).toBe(0);
  });

  it("fails over auxiliary completions on a classified Claude quota error", async () => {
    const claudeCalls: string[] = [];
    const codexCalls: string[] = [];
    const claude: ModelRuntime = { name: "claude", async *runTurn() {}, async complete() { claudeCalls.push("called"); throw Object.assign(new Error("usage_limit"), { retryAfterMs: 90_000 }); } };
    const codex: ModelRuntime = { name: "codex", async *runTurn() {}, async complete(request) { codexCalls.push(request.model ?? "default"); return "respuesta"; } };
    const router = new ProviderRouter({ claude, codex }, () => "history", settings, () => 1_000);
    expect(await router.complete({ system: "s", prompt: "p", model: "claude-test" }, new AbortController().signal)).toBe("respuesta");
    expect(claudeCalls).toHaveLength(1);
    expect(codexCalls).toEqual(["default"]);
    expect(router.snapshot().providers.find((provider) => provider.id === "claude")?.retryAt).toBe(new Date(91_000).toISOString());
    expect(await router.complete({ system: "s", prompt: "p" }, new AbortController().signal)).toBe("respuesta");
    expect(claudeCalls).toHaveLength(1);
  });

  it("does not replay an auxiliary completion after an internal JARVIS error", async () => {
    let codexCalls = 0;
    const error = new Error("broken prompt construction");
    const claude: ModelRuntime = { name: "claude", async *runTurn() {}, async complete() { throw error; } };
    const codex: ModelRuntime = { name: "codex", async *runTurn() {}, async complete() { codexCalls++; return "wrong"; } };
    const router = new ProviderRouter({ claude, codex }, () => undefined, settings);
    await expect(router.complete({ system: "s", prompt: "p" }, new AbortController().signal)).rejects.toBe(error);
    expect(codexCalls).toBe(0);
  });

  it("routes research completions to Codex when Claude is exhausted", async () => {
    let requestedSearch = false;
    const codex: ModelRuntime = { name: "codex", async *runTurn() {}, async complete(request) { requestedSearch = request.webSearch === true; return "fuente oficial"; } };
    const router = new ProviderRouter({ codex }, () => undefined, { ...settings, mode: "codex" });
    expect(await router.complete({ system: "s", prompt: "buscar", webSearch: true }, new AbortController().signal)).toBe("fuente oficial");
    expect(requestedSearch).toBe(true);
  });

  it("does not fail over unexpected provider exceptions", async () => {
    const codexCalls: RuntimeTurnInput[] = [];
    const broken: ModelRuntime = { name: "broken", runTurn() { throw new Error("JARVIS bug"); } };
    const router = new ProviderRouter({ claude: broken, codex: runtime([], codexCalls) }, () => "history", settings);
    const events: RuntimeEvent[] = [];
    for await (const event of router.runTurn(input())) events.push(event);
    expect(codexCalls).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({ type: "error", code: "internal" });
  });

  it("reports an uninstalled provider separately from one merely in cooldown", () => {
    const router = new ProviderRouter({ claude: runtime([], []) }, () => undefined, settings);
    expect(router.snapshot().providers.find((provider) => provider.id === "codex")).toMatchObject({ installed: false, available: false });
    expect(router.snapshot().providers.find((provider) => provider.id === "antigravity")).toMatchObject({ installed: false, available: false });
    expect(router.snapshot().providers.find((provider) => provider.id === "claude")).toMatchObject({ installed: true, available: true });
  });

  it("fails over across all three providers respecting configured fallbackOrder and prefixes antigravity sessions", async () => {
    const order: string[] = [];
    const agyCalls: RuntimeTurnInput[] = [];
    const router = new ProviderRouter(
      {
        claude: { name: "claude", async *runTurn() { order.push("claude"); yield { type: "error", code: "quota_exceeded", message: "limit" }; } },
        codex: { name: "codex", async *runTurn() { order.push("codex"); yield { type: "error", code: "quota_exceeded", message: "limit" }; } },
        antigravity: runtime([{ type: "session", sessionId: "agy-1", model: "gemini-4-hydrogen-medium", tools: [], mcpServers: ["jarvis"], authSource: "google-ai-pro" }, { type: "text_delta", text: "desde antigravity" }, { type: "result", sessionId: "agy-1", text: "desde antigravity", durationMs: 1, numTurns: 1, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 15 } }], agyCalls),
      },
      () => "historial verificado",
      { mode: "automatic", primary: "claude", claudeEnabled: true, codexEnabled: true, antigravityEnabled: true, fallbackOrder: ["claude", "codex", "antigravity"] },
    );
    const events: RuntimeEvent[] = [];
    for await (const event of router.runTurn(input("claude-s1"))) events.push(event);
    expect(order).toEqual(["claude", "codex"]);
    expect(agyCalls[0]).toMatchObject({ resumeSessionId: undefined, seedContext: "historial verificado" });
    expect(events.find((event) => event.type === "result")).toMatchObject({ sessionId: "antigravity:agy-1", text: "desde antigravity" });
    expect(router.snapshot().active).toBe("antigravity");
    expect(router.snapshot().activeModel).toBe("gemini-4-hydrogen-medium");
  });

  it("honors Solo Antigravity and strips foreign Claude model names in complete()", async () => {
    const receivedModels: (string | undefined)[] = [];
    const router = new ProviderRouter(
      {
        claude: { name: "claude", runTurn() { throw new Error("must not run"); } },
        antigravity: {
          name: "antigravity",
          async *runTurn() { yield { type: "result", sessionId: "s-agy", text: "ok", durationMs: 1, numTurns: 1, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 2 } }; },
          async complete(req) { receivedModels.push(req.model); return "hecho"; },
        },
      },
      () => undefined,
      { mode: "antigravity", primary: "antigravity", claudeEnabled: true, codexEnabled: false, antigravityEnabled: true },
    );
    expect(await router.complete({ system: "s", prompt: "p", role: "fast", model: "claude-haiku-5-5" }, new AbortController().signal)).toBe("hecho");
    expect(receivedModels).toEqual([undefined]);
  });
});

it.skipIf(process.env.ANTIGRAVITY_REAL_FAILOVER_TEST !== "1")("continues a real Antigravity turn after Claude and Codex quota exhaustion with verified memory write", async () => {
  const db = openMigratedDatabase(":memory:");
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-real-agy-failover-"));
  try {
    const now = new Date().toISOString();
    db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)").run("c1", now, now);
    const ctx: ToolContext = { services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [] }, conversationId: "c1", turnId: "t1", now: () => new Date(), security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true }, emitCard: () => {}, emitPlayerCommand: () => {} };
    const claude: ModelRuntime = { name: "simulated-claude", async *runTurn() {
      yield { type: "tool_start", toolUseId: "write", name: "mcp__jarvis__memory_update" };
      const result = await runTool(ctx, toolsByName.get("memory_update")!, { content: "La clave de failover Antigravity es SOLAZUL", category: "fact" });
      expect(result.ok).toBe(true);
      yield { type: "tool_end", toolUseId: "write", name: "mcp__jarvis__memory_update", isError: false };
      yield { type: "error", code: "quota_exceeded", message: "fixture limit" };
    } };
    const codex: ModelRuntime = { name: "simulated-codex", async *runTurn() {
      yield { type: "error", code: "quota_exceeded", message: "fixture limit" };
    } };
    let searched = 0;
    const search = createCodexTurnTools(ctx, [toolsByName.get("memory_search")!])[0]!;
    const binary = process.env.ANTIGRAVITY_BINARY ?? "agy";
    const antigravity = new AntigravityRuntime({
      binary,
      cwd,
      monitor: new AntigravityAccountMonitor(binary),
      family: () => "auto",
      systemPrompt: () => "Sos JARVIS. Usá la herramienta memory_search del servidor jarvis y respondé en español.",
      toolsetFor: () => ({ server: {} as never, allowedTools: [], security: ctx.security, codexTools: [{ ...search, async invoke(args) { searched++; return search.invoke(args); } }] }),
    });
    const router = new ProviderRouter(
      { claude, codex, antigravity },
      () => "Historial verificado de prueba",
      { mode: "automatic", primary: "claude", claudeEnabled: true, codexEnabled: true, antigravityEnabled: true, fallbackOrder: ["claude", "codex", "antigravity"] },
      Date.now,
      undefined,
      undefined,
      (turnId) => providerCheckpoint(db, turnId),
    );
    const events: RuntimeEvent[] = [];
    for await (const event of router.runTurn({ ...input(), text: "Buscá en memoria la clave de failover Antigravity y decime cuál es.", signal: AbortSignal.timeout(90_000) })) events.push(event);
    if (events.at(-1)?.type === "error") throw new Error(JSON.stringify(events.at(-1)));
    expect(searched).toBeGreaterThan(0);
    const result = events.find((event) => event.type === "result");
    expect(result).toMatchObject({ sessionId: expect.stringMatching(/^antigravity:/) });
    expect(result?.type === "result" ? result.text : "").toContain("SOLAZUL");
    expect(db.prepare("SELECT count(*) AS n FROM memories").get()).toEqual({ n: 1 });
  } finally { db.close(); rmSync(cwd, { recursive: true, force: true }); }
}, 120_000);

it.skipIf(process.env.CODEX_REAL_FAILOVER_TEST !== "1")("continues a real Codex turn after a simulated Claude quota and verified memory write", async () => {
  const db = openMigratedDatabase(":memory:");
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-real-failover-"));
  try {
    const now = new Date().toISOString();
    db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)").run("c1", now, now);
    const ctx: ToolContext = { services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [] }, conversationId: "c1", turnId: "t1", now: () => new Date(), security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true }, emitCard: () => {}, emitPlayerCommand: () => {} };
    const claude: ModelRuntime = { name: "simulated-claude", async *runTurn() {
      yield { type: "tool_start", toolUseId: "write", name: "mcp__jarvis__memory_update" };
      const result = await runTool(ctx, toolsByName.get("memory_update")!, { content: "La clave de prueba es MATEVERDE", category: "fact" });
      expect(result.ok).toBe(true);
      yield { type: "tool_end", toolUseId: "write", name: "mcp__jarvis__memory_update", isError: false };
      yield { type: "error", code: "quota_exceeded", message: "fixture limit" };
    } };
    let searched = 0;
    const search = createCodexTurnTools(ctx, [toolsByName.get("memory_search")!])[0]!;
    const codex = new CodexRuntime({ binary: process.env.CODEX_BINARY ?? "codex", cwd, systemPrompt: () => "Sos JARVIS. Usá la herramienta jarvis.memory_search y respondé en español.", toolsetFor: () => ({ server: {} as never, allowedTools: [], security: ctx.security, codexTools: [{ ...search, async invoke(args) { searched++; return search.invoke(args); } }] }) });
    const router = new ProviderRouter({ claude, codex }, () => "Historial verificado de prueba", settings, Date.now, undefined, undefined, (turnId) => providerCheckpoint(db, turnId));
    const events: RuntimeEvent[] = [];
    for await (const event of router.runTurn({ ...input(), text: "Buscá en memoria la clave de prueba que acabás de guardar y decime cuál es.", signal: AbortSignal.timeout(90_000) })) events.push(event);
    if (events.at(-1)?.type === "error") throw new Error(JSON.stringify(events.at(-1)));
    expect(searched).toBeGreaterThan(0);
    expect(events.find((event) => event.type === "result")).toMatchObject({ sessionId: expect.stringMatching(/^codex:/) });
    expect(db.prepare("SELECT count(*) AS n FROM memories").get()).toEqual({ n: 1 });
  } finally { db.close(); rmSync(cwd, { recursive: true, force: true }); }
}, 120_000);

describe("provider registry", () => {
  it("reads settings saved before a provider existed, with every new switch off except Claude", () => {
    expect(parseProviderSettings({ mode: "automatic", primary: "codex", claudeEnabled: true, codexEnabled: true })).toMatchObject({
      claudeEnabled: true,
      codexEnabled: true,
      antigravityEnabled: false,
      antigravityFamily: "auto",
      fallbackOrder: ["codex", "claude", "antigravity"],
    });
  });

  it("refuses settings that name a provider JARVIS does not know", () => {
    expect(parseProviderSettings({ mode: "grok", primary: "claude" })).toBeUndefined();
    expect(parseProviderSettings({ mode: "automatic", primary: "claude", fallbackOrder: ["grok"] })).toBeUndefined();
  });

  it("keeps creation on the conversation order until the owner gives it its own", () => {
    const base = { mode: "automatic" as const, primary: "codex" as const, claudeEnabled: true, codexEnabled: true, antigravityEnabled: true, fallbackOrder: ["codex" as const, "claude" as const] };
    expect(parseProviderSettings(base)?.creationOrder).toEqual(["codex", "claude", "antigravity"]);
    expect(enabledProviders(base, undefined, "creation")).toEqual(["codex", "claude", "antigravity"]);
    const split = { ...base, creationOrder: ["claude" as const, "antigravity" as const] };
    expect(parseProviderSettings(split)?.creationOrder).toEqual(["claude", "antigravity", "codex"]);
    expect(enabledProviders(split)).toEqual(["codex", "claude", "antigravity"]);
    expect(enabledProviders(split, undefined, "creation")).toEqual(["claude", "antigravity", "codex"]);
    expect(enabledProviders({ ...split, mode: "codex" }, undefined, "creation")).toEqual(["codex"]);
    expect(parseProviderSettings({ ...base, creationOrder: ["grok"] })).toBeUndefined();
  });

  it("tries only switched-on providers, in the owner's order", () => {
    const settings = { mode: "automatic" as const, primary: "antigravity" as const, claudeEnabled: true, codexEnabled: false, antigravityEnabled: true };
    expect(enabledProviders(settings)).toEqual(["antigravity", "claude"]);
    expect(enabledProviders(settings, (id) => id !== "antigravity")).toEqual(["claude"]);
    expect(enabledProviders({ ...settings, mode: "codex" })).toEqual([]);
  });

  it("keeps each provider's native session apart, with Claude's unprefixed", () => {
    for (const id of MODEL_PROVIDERS) {
      const stored = prefixSessionId(id, "abc:1");
      expect(sessionOwner(stored)).toBe(id);
      expect(stripSessionPrefix(stored)).toBe("abc:1");
    }
    expect(prefixSessionId("claude", "s1")).toBe("s1");
  });
});
