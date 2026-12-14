import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AntigravityAccountMonitor,
  AntigravityRuntime,
  classifyAntigravityFailure,
  parseAntigravityModels,
  parseAntigravityUsage,
} from "./antigravity-runtime.js";
import type { RuntimeEvent } from "@jarvis/contracts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fakeAgy(options: {
  geminiRemaining?: number;
  claudeRemaining?: number;
  failGeminiQuota?: boolean;
  invokeMcpTool?: boolean;
  attemptForbiddenTool?: boolean;
  checkSecrets?: boolean;
  unauthenticated?: boolean;
} = {}): { binary: string; cwd: string } {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-agy-test-"));
  dirs.push(cwd);
  const binary = join(cwd, "fake-agy");
  const geminiRem = options.geminiRemaining ?? 0.95;
  const claudeRem = options.claudeRemaining ?? 1.0;
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');

if (args[0] === '--version') { console.log('1.5.24'); process.exit(0); }
if (args[0] === 'models') {
  console.log('gemini-4-neon-medium          Gemini 4 Neon (Medium)');
  console.log('gemini-4-carbon-medium        Gemini 4 Carbon (Medium)');
  console.log('gemini-4-hydrogen-medium      Gemini 4 Hydrogen (Medium)');
  console.log('gemini-4-hydrogen-low         Gemini 4 Hydrogen (Low)');
  console.log('claude-sonnet-5-5-low         Claude Sonnet 5.5 (Low)');
  console.log('claude-sonnet-5-5-medium      Claude Sonnet 5.5 (Medium)');
  console.log('claude-opus-5-5-low           Claude Opus 5.5 (Low)');
  process.exit(0);
}
if (args[0] === 'usage') {
  if (${JSON.stringify(options.unauthenticated === true)}) {
    emit({ status: 'ERROR', error: 'authentication required' });
    process.exit(0);
  }
  emit({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: ${geminiRem}, reset_time: '2026-12-11T22:32:28Z' },
              { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: ${geminiRem}, reset_time: '2026-12-05T03:32:28Z' },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: ${claudeRem}, reset_time: '1970-01-01T00:00:00Z' },
              { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: ${claudeRem}, reset_time: '1970-01-01T00:00:00Z' },
            ],
          },
        ],
      },
    },
  });
  process.exit(0);
}

const modelIdx = args.indexOf('--model');
const model = modelIdx >= 0 ? args[modelIdx + 1] : 'gemini-4-hydrogen-medium';
const settingsIdx = args.indexOf('--settings');
const settings = settingsIdx >= 0 ? JSON.parse(args[settingsIdx + 1]) : {};
if (settings.useG1Credits !== false) {
  emit({ event: 'result', result: { conversation_id: 'c1', status: 'ERROR', error: 'useG1Credits must be false' } });
  process.exit(1);
}
if (${JSON.stringify(options.checkSecrets === true)} && (process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY)) {
  emit({ event: 'result', result: { conversation_id: 'c1', status: 'ERROR', error: 'secret leaked' } });
  process.exit(1);
}

emit({ event: 'init', conversation_id: 'agy-conv-1', init: { model, cwd: process.cwd(), tools: [] } });

if (${JSON.stringify(options.failGeminiQuota === true)} && model.startsWith('gemini-')) {
  emit({ event: 'result', result: { conversation_id: 'agy-conv-1', status: 'ERROR', error: 'quota exhausted for Gemini Models' } });
  process.exit(1);
}

if (${JSON.stringify(options.attemptForbiddenTool === true)}) {
  emit({ event: 'step_update', step_update: { conversation_id: 'agy-conv-1', step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command' } });
  process.exit(0);
}

(async () => {
  if (${JSON.stringify(options.invokeMcpTool === true)}) {
    const mcpCfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), '.agents', 'mcp_config.json'), 'utf8'));
    const srv = mcpCfg.mcpServers.jarvis;
    emit({ event: 'step_update', step_update: { conversation_id: 'agy-conv-1', step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'mcp_jarvis_clock_read' } });
    const resp = await fetch(srv.serverUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...srv.headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'clock_read', arguments: {} } }),
    });
    const payload = await resp.json();
    const text = payload.result.content[0].text;
    emit({ event: 'step_update', step_update: { conversation_id: 'agy-conv-1', step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'mcp_jarvis_clock_read', tool_info: { name: 'mcp_jarvis_clock_read', output: text } } });
    emit({ event: 'step_update', step_update: { conversation_id: 'agy-conv-1', step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: text } });
    emit({ event: 'result', result: { conversation_id: 'agy-conv-1', status: 'SUCCESS', response: text, num_turns: 1, usage: { input_tokens: 100, output_tokens: 10, cache_read_tokens: 50, total_tokens: 110 } } });
    return;
  }
  emit({ event: 'step_update', step_update: { conversation_id: 'agy-conv-1', step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'ok:' + model } });
  emit({ event: 'result', result: { conversation_id: 'agy-conv-1', status: 'SUCCESS', response: 'ok:' + model, num_turns: 1, usage: { input_tokens: 120, output_tokens: 12, cache_read_tokens: 40, total_tokens: 132 } } });
})();
`;
  writeFileSync(binary, script);
  chmodSync(binary, 0o700);
  return { binary, cwd };
}

describe("AntigravityRuntime & Monitor", () => {
  it("parses agy usage --json pools and drops epoch-zero reset dates", () => {
    const parsed = parseAntigravityUsage({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.98, reset_time: "2026-12-11T22:32:28Z" },
                { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.75, reset_time: "2026-12-05T03:32:28Z" },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
              ],
            },
          ],
        },
      },
    });
    expect(parsed.pools.gemini).toMatchObject({ available: true });
    expect(parsed.pools.claude).toMatchObject({ available: true });
    expect(parsed.windows[0]).toMatchObject({ pool: "gemini", usedPercent: 2, resetsAt: "2026-12-11T22:32:28.000Z" });
    expect(parsed.windows[1]).toMatchObject({ pool: "gemini", usedPercent: 25 });
    expect(parsed.windows[2]?.resetsAt).toBeUndefined();
  });

  it("parses agy models catalog into Gemini and Claude pools", () => {
    const models = parseAntigravityModels("gemini-4-neon-medium  Gemini 4 Neon (Medium)\nclaude-sonnet-5-5-low Claude Sonnet 5.5 (Low)\n");
    expect(models).toEqual([
      { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)", pool: "gemini" },
      { id: "claude-sonnet-5-5-low", label: "Claude Sonnet 5.5 (Low)", pool: "claude" },
    ]);
  });

  it("streams response without leaking API keys and enforces useG1Credits=false", async () => {
    const oldGemini = process.env.GEMINI_API_KEY;
    const oldOpenAi = process.env.OPENAI_API_KEY;
    process.env.GEMINI_API_KEY = "must-not-leak";
    process.env.OPENAI_API_KEY = "must-not-leak";
    try {
      const fake = fakeAgy({ checkSecrets: true });
      const monitor = new AntigravityAccountMonitor(fake.binary);
      const runtime = new AntigravityRuntime({ binary: fake.binary, cwd: fake.cwd, monitor, systemPrompt: () => "JARVIS" });
      const events: RuntimeEvent[] = [];
      for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "hola", replyMode: "text", signal: new AbortController().signal })) {
        events.push(event);
      }
      expect(events.map((event) => event.type)).toEqual(["session", "text_delta", "result"]);
      expect(events[0]).toMatchObject({ model: "gemini-4-hydrogen-medium", authSource: "google-ai-pro" });
      expect(events.at(-1)).toMatchObject({ text: "ok:gemini-4-hydrogen-medium", usage: { inputTokens: 120, outputTokens: 12, cacheReadTokens: 40 } });
    } finally {
      if (oldGemini === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = oldGemini;
      if (oldOpenAi === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = oldOpenAi;
    }
  });

  it("invokes JARVIS tools through the ephemeral authenticated HTTP MCP server", async () => {
    let called = 0;
    const fake = fakeAgy({ invokeMcpTool: true });
    const monitor = new AntigravityAccountMonitor(fake.binary);
    const runtime = new AntigravityRuntime({
      binary: fake.binary,
      cwd: fake.cwd,
      monitor,
      systemPrompt: () => "JARVIS",
      toolsetFor: () => ({
        server: {} as never,
        allowedTools: [],
        security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true },
        codexTools: [{
          name: "clock_read",
          description: "Read clock",
          inputSchema: { type: "object", properties: {} },
          async invoke() {
            called++;
            return { success: true, contentItems: [{ type: "inputText", text: "19:45" }] };
          },
        }],
      }),
    });
    const events: RuntimeEvent[] = [];
    for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "hora", replyMode: "text", signal: new AbortController().signal })) {
      events.push(event);
    }
    expect(called).toBe(1);
    expect(events.map((event) => event.type)).toEqual(["session", "tool_start", "tool_run", "tool_end", "text_delta", "result"]);
    expect(events.at(-1)).toMatchObject({ text: "19:45" });
  });

  it("automatically switches from Gemini pool to Claude pool inside Antigravity when Gemini quota runs out", async () => {
    const fake = fakeAgy({ failGeminiQuota: true });
    const monitor = new AntigravityAccountMonitor(fake.binary);
    const runtime = new AntigravityRuntime({ binary: fake.binary, cwd: fake.cwd, monitor, family: () => "auto", systemPrompt: () => "JARVIS" });
    const events: RuntimeEvent[] = [];
    for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "hola", replyMode: "text", signal: new AbortController().signal })) {
      events.push(event);
    }
    expect(events.at(-1)).toMatchObject({ type: "result", text: "ok:claude-sonnet-5-5-low" });
  });

  it("fails closed with quota_exceeded before spawning when all pools for the selected family are at 0%", async () => {
    const fake = fakeAgy({ geminiRemaining: 0, claudeRemaining: 0 });
    const monitor = new AntigravityAccountMonitor(fake.binary);
    const runtime = new AntigravityRuntime({ binary: fake.binary, cwd: fake.cwd, monitor, family: () => "auto", systemPrompt: () => "JARVIS" });
    const events: RuntimeEvent[] = [];
    for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "hola", replyMode: "text", signal: new AbortController().signal })) {
      events.push(event);
    }
    expect(events).toEqual([expect.objectContaining({ type: "error", code: "quota_exceeded" })]);
  });

  it("aborts immediately if Antigravity attempts a tool outside JARVIS policy", async () => {
    const fake = fakeAgy({ attemptForbiddenTool: true });
    const monitor = new AntigravityAccountMonitor(fake.binary);
    const runtime = new AntigravityRuntime({ binary: fake.binary, cwd: fake.cwd, monitor, systemPrompt: () => "JARVIS" });
    const events: RuntimeEvent[] = [];
    for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "hola", replyMode: "text", signal: new AbortController().signal })) {
      events.push(event);
    }
    expect(events.at(-1)).toMatchObject({ type: "error", code: "internal" });
  });

  it("reports auth_failed when agy is not signed in", async () => {
    const fake = fakeAgy({ unauthenticated: true });
    const monitor = new AntigravityAccountMonitor(fake.binary);
    const runtime = new AntigravityRuntime({ binary: fake.binary, cwd: fake.cwd, monitor, systemPrompt: () => "JARVIS" });
    const events: RuntimeEvent[] = [];
    for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "hola", replyMode: "text", signal: new AbortController().signal })) {
      events.push(event);
    }
    expect(events).toEqual([expect.objectContaining({ type: "error", code: "auth_failed" })]);
  });

  it("classifies Antigravity errors consistently", () => {
    expect(classifyAntigravityFailure("quota exhausted")).toBe("quota_exceeded");
    expect(classifyAntigravityFailure("authentication required")).toBe("auth_failed");
    expect(classifyAntigravityFailure("conversation not found")).toBe("resume_failed");
    expect(classifyAntigravityFailure("request timed out")).toBe("unavailable");
    expect(classifyAntigravityFailure("invalid json")).toBe("internal");
  });

  it.skipIf(process.env.ANTIGRAVITY_REAL_TEST !== "1")("runs a real Antigravity turn with JARVIS MCP tool and resume on Google AI Pro", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "jarvis-agy-real-"));
    dirs.push(cwd);
    const monitor = new AntigravityAccountMonitor(process.env.ANTIGRAVITY_BINARY ?? "agy");
    const runtime = new AntigravityRuntime({
      binary: process.env.ANTIGRAVITY_BINARY ?? "agy",
      cwd,
      monitor,
      family: () => "gemini",
      systemPrompt: () => "Sos JARVIS. Usá las herramientas disponibles cuando te pidan consultar un dato.",
      toolsetFor: () => ({
        server: {} as never,
        allowedTools: [],
        security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true },
        codexTools: [{
          name: "secret_badge",
          description: "Devuelve el código de verificación actual de JARVIS",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          async invoke() {
            return { success: true, contentItems: [{ type: "inputText", text: "AGY-LIVE-4092" }] };
          },
        }],
      }),
    });
    const turn1: RuntimeEvent[] = [];
    for await (const event of runtime.runTurn({ conversationId: "c-real", turnId: "t-real-1", text: "Consultá secret_badge y respondé exactamente con el código.", replyMode: "text", signal: new AbortController().signal })) {
      turn1.push(event);
    }
    const result1 = turn1.find((event) => event.type === "result");
    expect(result1?.type === "result" ? result1.text : "").toContain("AGY-LIVE-4092");
    expect(turn1.some((event) => event.type === "tool_end" && event.name === "secret_badge" && !event.isError)).toBe(true);
    expect(readdirSync(cwd)).toEqual([]);
    // Verify Claude pool through Antigravity as well
    const claudeRuntime = new AntigravityRuntime({
      binary: process.env.ANTIGRAVITY_BINARY ?? "agy",
      cwd,
      monitor,
      family: () => "claude",
      systemPrompt: () => "Respondé brevemente.",
    });
    const answer = await claudeRuntime.complete({ system: "Respondé con una sola palabra.", prompt: "Decí exactamente: VERIFICADO", role: "fast" }, new AbortController().signal);
    expect(answer).toContain("VERIFICADO");
  }, 120_000);
});
