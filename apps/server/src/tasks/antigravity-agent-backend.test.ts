import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { AntigravityAgentBackend, withinOutputLimit } from "./antigravity-agent-backend.js";
import type { AgentRunRequest } from "./agent-backend.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fakeAgentAgy(options: {
  writeFixture?: boolean;
  failWriteOutside?: boolean;
  attemptForbiddenTool?: boolean;
  updateSteps?: boolean;
  failGeminiQuota?: boolean;
  resultError?: string;
} = {}): { binary: string; workspace: string } {
  const root = mkdtempSync(join(tmpdir(), "jarvis-agy-agent-test-"));
  dirs.push(root);
  const binary = join(root, "fake-agy");
  writeFileSync(join(root, ".keep"), "");
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');

if (args[0] === '--version') { console.log('1.5.24'); process.exit(0); }
if (args[0] === 'models') {
  console.log('gemini-4-neon-medium          Gemini 4 Neon (Medium)');
  console.log('gemini-4-carbon-medium        Gemini 4 Carbon (Medium)');
  console.log('claude-sonnet-5-5-medium      Claude Sonnet 5.5 (Medium)');
  console.log('claude-opus-5-5-low           Claude Opus 5.5 (Low)');
  process.exit(0);
}
if (args[0] === 'usage') {
  emit({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          { name: 'Gemini Models', buckets: [{ id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.9, reset_time: '2026-12-05T03:00:00Z' }] },
          { name: 'Claude and GPT models', buckets: [{ id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1.0, reset_time: '1970-01-01T00:00:00Z' }] },
        ],
      },
    },
  });
  process.exit(0);
}

const model = args[args.indexOf('--model') + 1];
emit({ event: 'init', conversation_id: 'agy-agent-1', init: { model, cwd: process.cwd(), tools: [] } });

if (${JSON.stringify(options.failGeminiQuota === true)} && model.startsWith('gemini-')) {
  emit({ event: 'result', result: { conversation_id: 'agy-agent-1', status: 'ERROR', error: 'quota exhausted' } });
  process.exit(1);
}
if (${JSON.stringify(options.attemptForbiddenTool === true)}) {
  emit({ event: 'step_update', step_update: { conversation_id: 'agy-agent-1', step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_file' } });
  process.exit(0);
}
if (${JSON.stringify(options.updateSteps === true)}) {
  emit({ event: 'step_update', step_update: { conversation_id: 'agy-agent-1', step_index: 1, state: 'COMPLETED', step_type: 'tool', tool_name: 'update_steps' } });
}

(async () => {
  const mcpCfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), '.agents', 'mcp_config.json'), 'utf8'));
  const srv = mcpCfg.mcpServers.jarvis_dev;
  const callTool = async (name, toolArgs) => {
    const resp = await fetch(srv.serverUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...srv.headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: toolArgs } }),
    });
    return resp.json();
  };
  if (${JSON.stringify(options.writeFixture === true)}) {
    await callTool('write_file', { path: 'hello.txt', content: 'from-antigravity' });
  }
  if (${JSON.stringify(options.failWriteOutside === true)}) {
    await callTool('write_file', { path: '../escape.txt', content: 'blocked' });
  }
  const resultError = ${JSON.stringify(options.resultError ?? null)};
  if (resultError) {
    emit({ event: 'result', result: { conversation_id: 'agy-agent-1', status: 'ERROR', error: resultError } });
    process.exit(1);
  }
  emit({
    event: 'result',
    result: {
      conversation_id: 'agy-agent-1',
      status: 'SUCCESS',
      response: JSON.stringify({ ok: true, model }),
      structured_output: { ok: true, model },
      num_turns: 1,
    },
  });
})();
`;
  writeFileSync(binary, script);
  chmodSync(binary, 0o700);
  return { binary, workspace: root };
}

function makeRequest(cwd: string, role: AgentRunRequest["role"] = "executor", resumeSessionId?: string): AgentRunRequest {
  return {
    role,
    ...(resumeSessionId ? { resumeSessionId } : {}),
    taskId: "t-agy-1",
    prompt: "Create hello.txt",
    dirs: { cwd, readable: [], forbiddenRoot: cwd },
    outputSchema: z.object({ ok: z.boolean(), model: z.string() }),
    signal: new AbortController().signal,
  };
}

describe("AntigravityAgentBackend", () => {
  it("keeps tool outputs below the size Antigravity moves to a file its model cannot open", async () => {
    const tool = (text: string) => withinOutputLimit({ name: "run_command", description: "", inputSchema: {}, invoke: async () => ({ success: true, contentItems: [{ type: "inputText", text }] }) });
    const [long] = (await tool("á".repeat(8_000)).invoke({})).contentItems;
    expect(long?.type === "inputText" && Buffer.byteLength(long.text)).toBeLessThan(10_240);
    expect(long).toMatchObject({ text: expect.stringContaining("Salida recortada: tenía 16000 bytes") });
    expect((await tool("corto").invoke({})).contentItems).toEqual([{ type: "inputText", text: "corto" }]);
  });


  it("runs scoped file mutations through jarvis_dev MCP without polluting the task workspace", async () => {
    const fake = fakeAgentAgy({ writeFixture: true });
    const backend = new AntigravityAgentBackend({ binary: fake.binary, timeoutMs: 30_000 });
    const result = await backend.run(makeRequest(fake.workspace, "executor"));
    expect(result.error).toBeUndefined();
    expect(result.output).toEqual({ ok: true, model: "gemini-4-carbon-medium" });
    expect(readFileSync(join(fake.workspace, "hello.txt"), "utf8")).toBe("from-antigravity");
    expect(existsSync(join(fake.workspace, ".agents"))).toBe(false);
  });

  it("assigns Neon to planner and switches to Antigravity Claude pool if Gemini hits quota", async () => {
    const fake = fakeAgentAgy({ failGeminiQuota: true });
    const backend = new AntigravityAgentBackend({ binary: fake.binary, family: () => "auto", timeoutMs: 30_000 });
    const result = await backend.run(makeRequest(fake.workspace, "planner"));
    expect(result.error).toBeUndefined();
    expect(result.output).toEqual({ ok: true, model: "claude-opus-5-5-low" });
  });

  it("returns internal instead of unavailable when a scoped write_file tool is denied", async () => {
    const fake = fakeAgentAgy({ failWriteOutside: true });
    const backend = new AntigravityAgentBackend({ binary: fake.binary, timeoutMs: 30_000 });
    const result = await backend.run(makeRequest(fake.workspace, "executor"));
    expect(result.error?.code).toBe("internal");
  });

  it("aborts if Antigravity attempts a native file tool outside jarvis_dev", async () => {
    const fake = fakeAgentAgy({ attemptForbiddenTool: true });
    const backend = new AntigravityAgentBackend({ binary: fake.binary, timeoutMs: 30_000 });
    const result = await backend.run(makeRequest(fake.workspace, "executor"));
    expect(result.error?.code).toBe("internal");
  });

  it("reports resume_failed only when a resumed conversation failed before changing anything", async () => {
    const untouched = fakeAgentAgy({ resultError: "conversation agy-old not found" });
    const backend = new AntigravityAgentBackend({ binary: untouched.binary, timeoutMs: 30_000 });
    expect((await backend.run(makeRequest(untouched.workspace, "executor", "agy-old"))).error?.code).toBe("resume_failed");

    const changed = fakeAgentAgy({ writeFixture: true, resultError: "stream ended unexpectedly" });
    const afterWrite = await new AntigravityAgentBackend({ binary: changed.binary, timeoutMs: 30_000 }).run(makeRequest(changed.workspace, "executor", "agy-old"));
    expect(readFileSync(join(changed.workspace, "hello.txt"), "utf8")).toBe("from-antigravity");
    expect(afterWrite.error?.code).toBe("internal");
  });

  it("never reports resume_failed for a fresh conversation, even when the error mentions resuming", async () => {
    const fake = fakeAgentAgy({ resultError: "could not resume the model stream" });
    const result = await new AntigravityAgentBackend({ binary: fake.binary, timeoutMs: 30_000 }).run(makeRequest(fake.workspace, "executor"));
    expect(result.error?.code).toBe("internal");
  });

  it("permits harmless Antigravity planning updates", async () => {
    const fake = fakeAgentAgy({ updateSteps: true });
    const backend = new AntigravityAgentBackend({ binary: fake.binary, timeoutMs: 30_000 });
    const result = await backend.run(makeRequest(fake.workspace, "executor"));
    expect(result.error).toBeUndefined();
  });

  it.skipIf(process.env.ANTIGRAVITY_REAL_AGENT_TEST !== "1")("executes a real Antigravity planner and scoped executor turn", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "jarvis-agy-real-agent-"));
    dirs.push(cwd);
    const backend = new AntigravityAgentBackend({ binary: process.env.ANTIGRAVITY_BINARY ?? "agy", family: () => "gemini", timeoutMs: 90_000 });
    const result = await backend.run({
      role: "executor",
      taskId: "real-agy-exec",
      prompt: "Creá el archivo nota.txt con el contenido exacto 'JARVIS_AGY_OK' usando write_file, leelo con read_file para verificarlo, y devolvé JSON con created: true y content.",
      dirs: { cwd, readable: [], forbiddenRoot: cwd },
      outputSchema: z.object({ created: z.boolean(), content: z.string() }),
      signal: new AbortController().signal,
    });
    expect(result.error).toBeUndefined();
    expect(result.output).toEqual({ created: true, content: "JARVIS_AGY_OK" });
    expect(readFileSync(join(cwd, "nota.txt"), "utf8").trim()).toBe("JARVIS_AGY_OK");
    expect(existsSync(join(cwd, ".agents"))).toBe(false);
  }, 120_000);
});
