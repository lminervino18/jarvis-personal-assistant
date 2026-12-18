import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const queryMock = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ query: queryMock }));

import { ClaudeAgentBackend, type ClaudeAgentConfig } from "../tasks/claude-agent-backend.js";
import { AgentProviderHealth } from "../tasks/provider-health.js";
import { accountEnv, ClaudeAccounts, ORIGINAL_ACCOUNT, sessionIn, tagSession } from "./claude-accounts.js";
import { ClaudeAgentRuntime } from "./claude-runtime.js";
import { RuntimeCompletionError } from "./model-profiles.js";

const TEAM = "aaaaaaaaaaaa";
const MAX = "bbbbbbbbbbbb";
const NOW = Date.parse("2026-12-18T12:00:00Z");

const dirs: string[] = [];
afterEach(() => {
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
  queryMock.mockReset();
});

function accountsIn(order: { id: string; enabled: boolean }[], now = () => NOW) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-claude-accounts-"));
  dirs.push(dir);
  const accounts = new ClaudeAccounts({ listPath: join(dir, "list.json"), mirrorPath: join(dir, "work", "list.json"), statePath: join(dir, "work", "state.json"), root: join(dir, "logins"), now });
  accounts.save(order);
  return { accounts, dir };
}

describe("Claude accounts", () => {
  it("is the original account alone until the owner links another", () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-claude-accounts-"));
    dirs.push(dir);
    const accounts = new ClaudeAccounts({ listPath: join(dir, "missing.json"), mirrorPath: join(dir, "work", "list.json"), statePath: join(dir, "state.json") });
    expect(accounts.list()).toEqual([{ id: ORIGINAL_ACCOUNT, enabled: true }]);
    expect(JSON.parse(readFileSync(join(dir, "work", "list.json"), "utf8"))).toEqual({ accounts: [{ id: ORIGINAL_ACCOUNT, enabled: true }] });
  });

  it("works with the first switched-on account and keeps the list mirrored for the runner", () => {
    const { accounts, dir } = accountsIn([{ id: TEAM, enabled: false }, { id: MAX, enabled: true }, { id: ORIGINAL_ACCOUNT, enabled: true }]);
    expect(accounts.pick()?.id).toBe(MAX);
    expect(accounts.configDir(MAX)).toBe(join(dir, "logins", MAX));
    expect(accounts.configDir(ORIGINAL_ACCOUNT)).toBeUndefined();
    expect(JSON.parse(readFileSync(join(dir, "work", "list.json"), "utf8")).accounts.map((account: { id: string }) => account.id)).toEqual([TEAM, MAX, ORIGINAL_ACCOUNT]);
  });

  it("rests a refused account until its reset and says when the first one comes back", () => {
    let now = NOW;
    const { accounts } = accountsIn([{ id: TEAM, enabled: true }, { id: ORIGINAL_ACCOUNT, enabled: true }], () => now);
    expect(accounts.rest(TEAM, "quota", 3 * 3_600_000)).toBe(true);
    expect(accounts.pick()?.id).toBe(ORIGINAL_ACCOUNT);
    expect(accounts.rest(ORIGINAL_ACCOUNT, "login")).toBe(false);
    expect(accounts.blocked()).toEqual({ reason: "quota", retryAt: NOW + 5 * 60_000 });
    now = NOW + 5 * 60_000 + 1;
    expect(accounts.pick()?.id).toBe(ORIGINAL_ACCOUNT);
    accounts.clear(TEAM);
    expect(accounts.pick()?.id).toBe(TEAM);
  });

  it("cannot use a linked account without the folder of logins", () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-claude-accounts-"));
    dirs.push(dir);
    const accounts = new ClaudeAccounts({ listPath: join(dir, "list.json"), statePath: join(dir, "state.json") });
    accounts.save([{ id: TEAM, enabled: true }, { id: ORIGINAL_ACCOUNT, enabled: true }]);
    expect(accounts.pick()?.id).toBe(ORIGINAL_ACCOUNT);
  });

  it("keeps each session under the account whose folder holds it", () => {
    expect(tagSession(ORIGINAL_ACCOUNT, "s1")).toBe("s1");
    expect(tagSession(TEAM, "s1")).toBe(`${TEAM}:s1`);
    expect(sessionIn(TEAM, `${TEAM}:s1`)).toBe("s1");
    expect(sessionIn(ORIGINAL_ACCOUNT, "0b8f1c2a-1111-4c3d-9e5f-123456789abc")).toBe("0b8f1c2a-1111-4c3d-9e5f-123456789abc");
    expect(sessionIn(ORIGINAL_ACCOUNT, `${TEAM}:s1`)).toBeUndefined();
    expect(sessionIn(TEAM, "s1")).toBeUndefined();
  });

  it("signs a linked account in with its own folder and never with the process's token", () => {
    const env = { PATH: "/bin", CLAUDE_CONFIG_DIR: "/data/claude", CLAUDE_CODE_OAUTH_TOKEN: "chat-token" };
    expect(accountEnv(env, undefined)).toBe(env);
    expect(accountEnv(env, "/claude-accounts/x")).toEqual({ PATH: "/bin", CLAUDE_CONFIG_DIR: "/claude-accounts/x" });
  });

  it("lets the runner use Claude while any account can, and keeps quota out of Claude's own circuit", () => {
    const { accounts, dir } = accountsIn([{ id: TEAM, enabled: true }, { id: ORIGINAL_ACCOUNT, enabled: true }]);
    const health = new AgentProviderHealth(join(dir, "circuits.json"), () => NOW, accounts);
    accounts.rest(TEAM, "quota", 3_600_000);
    health.failed("claude", "usage_limit", 3_600_000);
    expect(health.usable("claude")).toBe(true);
    accounts.rest(ORIGINAL_ACCOUNT, "quota", 2 * 3_600_000);
    expect(health.usable("claude")).toBe(false);
    expect(health.nextRetryAt(["claude"])).toBe(NOW + 3_600_000);
    health.failed("claude", "unavailable", 60_000);
    accounts.clear(TEAM);
    expect(health.usable("claude")).toBe(false);
  });
});

const toolset = () => ({ server: {} as never, allowedTools: [], security: { tainted: false, taintSources: new Set<string>(), authorizeWrite: async () => true } });

function runtimeWith(accounts: ClaudeAccounts, dir: string) {
  return new ClaudeAgentRuntime({ workspaceDir: join(dir, "workspace"), timezone: "UTC", maxTurns: 2, allowOverage: false, configDir: "/data/claude", oauthToken: "chat-token", accounts, systemPrompt: () => "JARVIS", toolsetFor: toolset });
}

function stream(messages: object[]) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const message of messages) yield message;
    },
    close() {},
  };
}

const refused = { type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "seven_day", resetsAt: NOW / 1000 + 7_200 } };
const answered = (session: string, text = "listo") => [
  { type: "system", subtype: "init", session_id: session, model: "claude-sonnet-5-5", tools: [], mcp_servers: [], apiKeySource: "none" },
  { type: "result", subtype: "success", session_id: session, result: text, duration_ms: 1, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } },
];

async function collect(events: AsyncIterable<{ type: string }>) {
  const all = [];
  for await (const event of events) all.push(event);
  return all;
}

describe("the chat on several Claude accounts", () => {
  it("passes a fresh turn to the next account when one is out of quota, before anything was shown", async () => {
    const { accounts, dir } = accountsIn([{ id: TEAM, enabled: true }, { id: ORIGINAL_ACCOUNT, enabled: true }], Date.now);
    const envs: Record<string, string>[] = [];
    queryMock.mockImplementation((input: { options: { env: Record<string, string> } }) => {
      envs.push(input.options.env);
      return stream(envs.length === 1 ? [refused] : answered("s2"));
    });
    const events = await collect(runtimeWith(accounts, dir).runTurn({ conversationId: "c", turnId: "t", text: "hola", replyMode: "text", seedContext: "lo anterior", signal: new AbortController().signal }));
    expect(events.at(-1)).toMatchObject({ type: "result", sessionId: "s2", text: "listo" });
    expect(events.some((event) => event.type === "error")).toBe(false);
    expect(envs[0]).toMatchObject({ CLAUDE_CONFIG_DIR: join(dir, "logins", TEAM) });
    expect(envs[0]).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    expect(envs[1]).toMatchObject({ CLAUDE_CONFIG_DIR: "/data/claude", CLAUDE_CODE_OAUTH_TOKEN: "chat-token" });
    expect(accounts.resting(TEAM)?.reason).toBe("quota");
  });

  it("names a linked account's session after it, and asks for a new session when the account changed", async () => {
    const { accounts, dir } = accountsIn([{ id: TEAM, enabled: true }, { id: ORIGINAL_ACCOUNT, enabled: true }], Date.now);
    queryMock.mockImplementation(() => stream(answered("s1")));
    const runtime = runtimeWith(accounts, dir);
    const first = await collect(runtime.runTurn({ conversationId: "c", turnId: "t1", text: "hola", replyMode: "text", signal: new AbortController().signal }));
    expect(first.at(-1)).toMatchObject({ type: "result", sessionId: `${TEAM}:s1` });
    accounts.rest(TEAM, "quota");
    const second = await collect(runtime.runTurn({ conversationId: "c", turnId: "t2", text: "seguimos", replyMode: "text", resumeSessionId: `${TEAM}:s1`, signal: new AbortController().signal }));
    expect(second).toEqual([{ type: "error", code: "resume_failed", message: "The Claude session belongs to another account" }]);
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it("says when the first account comes back once every account is out of quota", async () => {
    const { accounts, dir } = accountsIn([{ id: TEAM, enabled: true }, { id: ORIGINAL_ACCOUNT, enabled: true }], Date.now);
    queryMock.mockImplementation(() => stream([refused]));
    const events = await collect(runtimeWith(accounts, dir).runTurn({ conversationId: "c", turnId: "t", text: "hola", replyMode: "text", signal: new AbortController().signal }));
    expect(queryMock).toHaveBeenCalledTimes(2);
    expect(events.at(-1)).toMatchObject({ type: "error", code: "quota_exceeded", retryAfterMs: expect.any(Number) });
  });

  it("answers a completion from the next account and fails only when none is left", async () => {
    const { accounts, dir } = accountsIn([{ id: TEAM, enabled: true }, { id: ORIGINAL_ACCOUNT, enabled: true }], Date.now);
    let calls = 0;
    queryMock.mockImplementation(() => stream(++calls === 1 ? [refused] : answered("x", "resumen")));
    const runtime = runtimeWith(accounts, dir);
    await expect(runtime.complete({ system: "s", prompt: "p", role: "fast" }, new AbortController().signal)).resolves.toBe("resumen");
    queryMock.mockImplementation(() => stream([refused]));
    await expect(runtime.complete({ system: "s", prompt: "p", role: "fast" }, new AbortController().signal)).rejects.toBeInstanceOf(RuntimeCompletionError);
    expect(accounts.pick()).toBeUndefined();
  });
});

describe("delegated work on several Claude accounts", () => {
  it("takes over from the verified state on the next account when one runs out", async () => {
    const { accounts, dir } = accountsIn([{ id: TEAM, enabled: true }, { id: ORIGINAL_ACCOUNT, enabled: true }], Date.now);
    const calls: { prompt: string; env: Record<string, string>; resume?: string }[] = [];
    queryMock.mockImplementation((input: { prompt: string; options: { env: Record<string, string>; resume?: string } }) => {
      calls.push({ prompt: input.prompt, env: input.options.env, resume: input.options.resume });
      return {
        ...stream(calls.length === 1 ? [refused] : [{ type: "result", subtype: "success", session_id: "o1", total_cost_usd: 0.1, num_turns: 3, modelUsage: {}, structured_output: { done: true } }]),
        interrupt: async () => {},
      };
    });
    const config: ClaudeAgentConfig = {
      models: { planner: "claude-sonnet-5-5", executor: "claude-sonnet-5-5", reviewer: "claude-sonnet-5-5" },
      subagentModel: "claude-haiku-5-5",
      effort: { planner: "low", executor: "low", reviewer: "low" },
      maxTurns: { planner: 5, executor: 5, reviewer: 5 },
      timeoutMs: 60_000,
      allowedFamilies: ["sonnet", "haiku"],
      allowedDomains: [],
      bash: false,
      sandboxRequired: false,
      weakerNestedSandbox: false,
      oauthToken: "agent-token",
      accounts,
    };
    const result = await new ClaudeAgentBackend(config).run({
      role: "executor",
      taskId: "1",
      prompt: "Arreglá el botón",
      dirs: { cwd: dir, readable: [], forbiddenRoot: join(dir, "tasks") },
      outputSchema: z.object({ done: z.boolean() }),
      resumeSessionId: `${TEAM}:t1`,
      signal: new AbortController().signal,
    });
    expect(result).toMatchObject({ output: { done: true }, sessionId: "o1", turns: 3 });
    expect(result.error).toBeUndefined();
    expect(calls[0]).toMatchObject({ resume: "t1", env: { CLAUDE_CONFIG_DIR: join(dir, "logins", TEAM) } });
    expect(calls[0]!.env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    expect(calls[1]).toMatchObject({ resume: undefined, env: { CLAUDE_CODE_OAUTH_TOKEN: "agent-token" } });
    expect(calls[1]!.prompt).toContain("Transferencia verificada de JARVIS");
    expect(calls[1]!.prompt).toContain("Arreglá el botón");
  });
});
