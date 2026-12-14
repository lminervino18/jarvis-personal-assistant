import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

const queryMock = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ query: queryMock }));

import { ClaudeAgentRuntime } from "./claude-runtime.js";
import { PlanUsageMonitor } from "./plan-usage.js";

it("records official Claude SDK usage from a normal turn without an extra probe", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-claude-usage-turn-"));
  try {
    queryMock.mockImplementation(() => ({
      async *[Symbol.asyncIterator]() {
        yield { type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.42, resetsAt: 1_795_858_800 } };
        yield { type: "result", subtype: "success", session_id: "s1", result: "listo", duration_ms: 1, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } };
      },
      close() {},
    }));
    const monitor = new PlanUsageMonitor(join(dir, "usage.json"), () => new Date("2026-11-28T06:30:00Z"));
    const runtime = new ClaudeAgentRuntime({ workspaceDir: dir, timezone: "America/Argentina/Buenos_Aires", maxTurns: 2, allowOverage: false, systemPrompt: () => "JARVIS", toolsetFor: () => ({ server: {} as never, allowedTools: [], security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true } }), onRateLimit: (info) => monitor.observe(info) });
    const events = [];
    for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "hola", replyMode: "text", signal: new AbortController().signal })) events.push(event);
    expect(events.at(-1)).toMatchObject({ type: "result", text: "listo" });
    expect(monitor.read()?.session).toMatchObject({ utilization: 0.42, resetsAt: "2026-11-28T09:40:00.000Z" });
    expect(queryMock).toHaveBeenCalledTimes(1);
  } finally { rmSync(dir, { recursive: true, force: true }); queryMock.mockReset(); }
});

it("reads the plan usage with the full login, without the chat token and with the usage traffic allowed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-claude-usage-read-"));
  try {
    let env: Record<string, string> = {};
    queryMock.mockImplementation((input: { options: { env: Record<string, string> } }) => {
      env = input.options.env;
      return {
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({
          rate_limits_available: true,
          rate_limits: { five_hour: { utilization: 42, resets_at: "2026-12-09T03:40:00.096104+00:00" }, seven_day: { utilization: 20, resets_at: "2026-12-14T06:00:00+00:00" }, seven_day_opus: null, seven_day_sonnet: null },
        }),
        close() {},
      };
    });
    const runtime = new ClaudeAgentRuntime({ workspaceDir: dir, timezone: "America/Argentina/Buenos_Aires", maxTurns: 2, allowOverage: false, configDir: "/data/claude", oauthToken: "chat-token", usageConfigDir: "/data/claude-usage", systemPrompt: () => "JARVIS", toolsetFor: () => ({ server: {} as never, allowedTools: [], security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true } }) });

    const report = await runtime.planUsage(new AbortController().signal);

    expect(report).toMatchObject({ session: { utilization: 0.42, resetsAt: "2026-12-09T03:40:00.096104+00:00" }, week: { utilization: 0.2 } });
    expect(env.CLAUDE_CONFIG_DIR).toBe("/data/claude-usage");
    expect(env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    expect(env).not.toHaveProperty("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC");
    expect(env).toMatchObject({ DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1" });
  } finally { rmSync(dir, { recursive: true, force: true }); queryMock.mockReset(); }
});
