import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { toolInputs, toolNames } from "@jarvis/contracts";
import { CodexConnection, CodexRuntime, codexAppServerArgs, codexInputSchema } from "./codex-runtime.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fakeCodex(allowed: boolean, invokeTool = false, inspectImage = false, threadFailure?: string, startedItem?: object): { binary: string; cwd: string } {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-test-"));
  dirs.push(cwd);
  const binary = join(cwd, "fake-codex");
  const source = `#!/usr/bin/env node
const rl = require('node:readline').createInterface({input:process.stdin});
const fs = require('node:fs');
const send = (value) => process.stdout.write(JSON.stringify(value)+'\\n');
rl.on('line', (line) => {
  const msg=JSON.parse(line);
  if (msg.method==='initialized') return;
  if (msg.method==='initialize') return send({id:msg.id,result:{}});
  if (msg.method==='account/read') return send({id:msg.id,result:{account:{type:process.env.OPENAI_API_KEY?'apiKey':'chatgpt'}}});
  if (msg.method==='account/rateLimits/read') return send({id:msg.id,result:{ordinaryUsageAllowed:${allowed}}});
  if (msg.method==='model/list') return send({id:msg.id,result:{data:[{model:'codex-default',isDefault:true}]}});
  if (msg.method==='thread/start' || msg.method==='thread/resume') { let failure=${JSON.stringify(threadFailure ?? null)}; if (failure && failure.startsWith('once:')) { const mark=__dirname+'/failed-once'; if (fs.existsSync(mark)) failure=null; else { fs.writeFileSync(mark,'1'); failure=failure.slice(5); } } return failure ? send({id:msg.id,error:{code:-32001,message:failure}}) : send({id:msg.id,result:{thread:{id:'thread-1'}}}); }
  if (msg.method==='turn/start') {
    send({id:msg.id,result:{turn:{id:'turn-1'}}});
    if (${inspectImage}) {
      const image=msg.params.input.find((item)=>item.type==='localImage');
      const ok=!!image && fs.existsSync(image.path);
      send({method:'item/agentMessage/delta',params:{threadId:'thread-1',delta:ok?'image ok':'image missing'}});
      send({method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
      return;
    }
    if (${invokeTool}) {
      send({id:101,method:'item/tool/call',params:{threadId:'thread-1',turnId:'turn-1',callId:'call-1',namespace:'jarvis',tool:'clock_read',arguments:{}}});
      return;
    }
    if (process.argv.includes('web_search="live"')) {
      send({method:'item/agentMessage/delta',params:{threadId:'thread-1',delta:'Voy a buscar los enlaces.'}});
      send({method:'item/started',params:{threadId:'thread-1',item:{type:'webSearch',id:'web-1'}}});
    }
    const started=${JSON.stringify(startedItem ?? null)};
    if (started) send({method:'item/started',params:{threadId:'thread-1',item:started}});
    send({method:'item/agentMessage/delta',params:{threadId:'thread-1',delta:'listo'}});
    send({method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  }
  if (msg.id===101 && msg.result) {
    send({method:'item/agentMessage/delta',params:{threadId:'thread-1',delta:msg.result.contentItems[0].text}});
    send({method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  }
});`;
  writeFileSync(binary, source);
  chmodSync(binary, 0o700);
  return { binary, cwd };
}

describe("codexAppServerArgs", () => {
  it("leaves native image generation on only for the image sidecar", () => {
    expect(codexAppServerArgs("chat", false)).toContain("features.image_generation=false");
    expect(codexAppServerArgs("agent", false)).toContain("features.image_generation=false");
    expect(codexAppServerArgs("image", false)).not.toContain("features.image_generation=false");
    expect(codexAppServerArgs("image", false)).toContain("features.shell_tool=false");
  });
});

describe("codexInputSchema", () => {
  it("turns a tuple into an array of its first schema and drops additionalItems", () => {
    const tuple = { type: "array", items: [{ type: "number" }, { type: "number" }], additionalItems: false, minItems: 2, maxItems: 2 };
    expect(codexInputSchema({ type: "object", properties: { points: { type: "array", items: tuple } } })).toEqual({
      type: "object",
      properties: { points: { type: "array", items: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 } } },
    });
  });

  it("accepts any of the schemas when a tuple mixes them", () => {
    const tuple = { type: "array", items: [{ type: "number" }, { type: "string" }] };
    expect(codexInputSchema(tuple)).toEqual({ type: "array", items: { anyOf: [{ type: "number" }, { type: "string" }] } });
  });

  it("leaves a schema without tuples as it was", () => {
    const schema = { type: "object", properties: { a: { type: "array", items: { type: "string" } } }, required: ["a"] };
    expect(codexInputSchema(schema)).toEqual(schema);
  });
});

describe("CodexRuntime", () => {
  it("streams a result without passing the server API key to the child", async () => {
    const old = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "must-not-leak";
    try {
      const runtime = new CodexRuntime({ ...fakeCodex(true), systemPrompt: () => "JARVIS" });
      const events = [];
      for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "hola", replyMode: "text", signal: new AbortController().signal })) events.push(event);
      expect(events.map((event) => event.type)).toEqual(["session", "text_delta", "result"]);
      expect(events[0]).toMatchObject({ model: "codex-default" });
      expect(events.at(-1)).toMatchObject({ text: "listo" });
    } finally {
      if (old === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = old;
    }
  });

  it("fails closed when included subscription usage is not allowed", async () => {
    const runtime = new CodexRuntime({ ...fakeCodex(false), systemPrompt: () => "JARVIS" });
    const events = [];
    for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "hola", replyMode: "text", signal: new AbortController().signal })) events.push(event);
    expect(events).toEqual([expect.objectContaining({ type: "error", code: "quota_exceeded" })]);
  });

  it("classifies thread quota failures separately from configuration defects", async () => {
    for (const [reason, code] of [["usage limit reached", "quota_exceeded"], ["invalid model configuration", "unavailable"]] as const) {
      const runtime = new CodexRuntime({ ...fakeCodex(true, false, false, reason), systemPrompt: () => "JARVIS" });
      const events = [];
      for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "hola", replyMode: "text", signal: new AbortController().signal })) events.push(event);
      expect(events).toEqual([expect.objectContaining({ type: "error", code })]);
    }
  });

  it("opens the thread again once when it fails for an unknown reason", async () => {
    const runtime = new CodexRuntime({ ...fakeCodex(true, false, false, "once:thread store busy"), systemPrompt: () => "JARVIS" });
    const events = [];
    for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "hola", replyMode: "text", signal: new AbortController().signal })) events.push(event);
    expect(events.map((event) => event.type)).toEqual(["session", "text_delta", "result"]);
  });

  it("does not open the thread again when the failure is a quota limit", async () => {
    const runtime = new CodexRuntime({ ...fakeCodex(true, false, false, "once:usage limit reached"), systemPrompt: () => "JARVIS" });
    const events = [];
    for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "hola", replyMode: "text", signal: new AbortController().signal })) events.push(event);
    expect(events).toEqual([expect.objectContaining({ type: "error", code: "quota_exceeded" })]);
  });

  it("keeps the real reason of a thread failure for the log", async () => {
    const runtime = new CodexRuntime({ ...fakeCodex(true, false, false, "invalid model configuration"), systemPrompt: () => "JARVIS" });
    const events = [];
    for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "hola", replyMode: "text", signal: new AbortController().signal })) events.push(event);
    expect(events).toEqual([expect.objectContaining({ type: "error", message: expect.stringContaining("invalid model configuration") })]);
  });

  it("executes a dynamic tool through JARVIS's per-turn toolset", async () => {
    let invoked = 0;
    const runtime = new CodexRuntime({ ...fakeCodex(true, true), systemPrompt: () => "JARVIS", toolsetFor: () => ({
      server: {} as never, allowedTools: [], security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true },
      codexTools: [{ name: "clock_read", description: "Read clock", inputSchema: { type: "object", properties: {} }, async invoke() { invoked++; return { success: true, contentItems: [{ type: "inputText", text: "12:00" }] }; } }],
    }) });
    const events = [];
    for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "hora", replyMode: "text", signal: new AbortController().signal })) events.push(event);
    expect(invoked).toBe(1);
    expect(events.map((event) => event.type)).toEqual(["session", "tool_start", "tool_run", "tool_end", "text_delta", "result"]);
    expect(events.at(-1)).toMatchObject({ text: "12:00" });
  });

  it("lets Codex list its empty MCP resources but stops any other MCP tool", async () => {
    const run = async (item: object) => {
      const runtime = new CodexRuntime({ ...fakeCodex(true, false, false, undefined, item), systemPrompt: () => "JARVIS" });
      const events = [];
      for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "ordená el drive", replyMode: "text", signal: new AbortController().signal })) events.push(event);
      return events.at(-1);
    };
    expect(await run({ type: "mcpToolCall", id: "mcp-1", server: "codex", tool: "list_mcp_resources", arguments: {} })).toMatchObject({ type: "result", text: "listo" });
    expect(await run({ type: "mcpToolCall", id: "mcp-2", server: "codex", tool: "read_mcp_resource", arguments: {} })).toMatchObject({ type: "error", code: "internal" });
    expect(await run({ type: "mcpToolCall", id: "mcp-3", server: "google_drive", tool: "list_mcp_resources", arguments: {} })).toMatchObject({ type: "error", code: "internal" });
  });

  it("passes image attachments as temporary localImage inputs and deletes them", async () => {
    const options = fakeCodex(true, false, true);
    const runtime = new CodexRuntime({ ...options, systemPrompt: () => "JARVIS" });
    const events = [];
    for await (const event of runtime.runTurn({ conversationId: "c", turnId: "t", text: "imagen", files: [{ mediaType: "image/png", data: "aGVsbG8=" }], replyMode: "text", signal: new AbortController().signal })) events.push(event);
    expect(events.at(-1)).toMatchObject({ type: "result", text: "image ok" });
    expect(readdirSync(options.cwd).some((name) => name.startsWith("attachments-"))).toBe(false);
  });

  it("permits official Codex web search only for a web-search completion and answers only what follows it", async () => {
    const runtime = new CodexRuntime({ ...fakeCodex(true), systemPrompt: () => "JARVIS" });
    expect(await runtime.complete({ system: "investigá", prompt: "tema", webSearch: true }, new AbortController().signal)).toBe("listo");
  });
});

it.skipIf(process.env.CODEX_REAL_TEST !== "1")("uses a real ChatGPT Codex turn to call a JARVIS dynamic tool", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-real-"));
  dirs.push(cwd);
  let invoked = 0;
  const runtime = new CodexRuntime({ binary: process.env.CODEX_BINARY ?? "codex", cwd, systemPrompt: () => "Sos JARVIS. Usá la herramienta indicada.", toolsetFor: () => ({
    server: {} as never, allowedTools: [], security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true },
    codexTools: [{ name: "clock_read", description: "Obtener hora actual de prueba", inputSchema: { type: "object", properties: {}, additionalProperties: false }, async invoke() { invoked++; return { success: true, contentItems: [{ type: "inputText", text: "12:34" }] }; } }],
  }) });
  const events = [];
  for await (const event of runtime.runTurn({ conversationId: "real", turnId: "real-tool", text: "Llamá a jarvis.clock_read una vez y respondé solo con la hora recibida.", replyMode: "text", signal: AbortSignal.timeout(90_000) })) events.push(event);
  if (events.at(-1)?.type === "error") throw new Error(JSON.stringify(events.at(-1)));
  expect(events.at(-1)).toMatchObject({ type: "result" });
  expect(invoked).toBe(1);
  expect(events.find((event) => event.type === "tool_end")).toMatchObject({ name: "clock_read", isError: false });
});

it.skipIf(process.env.CODEX_REAL_CATALOG_TEST !== "1")("registers the full JARVIS tool catalog with a real Codex app-server", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-catalog-real-"));
  dirs.push(cwd);
  const connection = new CodexConnection(process.env.CODEX_BINARY ?? "codex", cwd);
  try {
    await connection.initialize(true);
    const dynamicTools = [{ type: "namespace", name: "jarvis", description: "JARVIS tools", tools: toolNames.map((name) => ({ type: "function", name, description: name, inputSchema: z.toJSONSchema(z.object(toolInputs[name] as z.ZodRawShape).strict(), { target: "draft-7" }) })) }];
    const result = await connection.request("thread/start", { cwd, approvalPolicy: "never", sandbox: "read-only", dynamicTools });
    expect((result.thread as Record<string, unknown>).id).toBeTruthy();
  } finally { connection.close(); await connection.waitClosed(); }
});

it.skipIf(process.env.CODEX_REAL_IMAGE_TEST !== "1")("processes a synthetic image through a real ChatGPT Codex turn", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-image-real-"));
  dirs.push(cwd);
  const image = join(cwd, "red.png");
  const generated = spawnSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=64x64", "-frames:v", "1", image], { timeout: 10_000 });
  expect(generated.status).toBe(0);
  const runtime = new CodexRuntime({ binary: process.env.CODEX_BINARY ?? "codex", cwd, systemPrompt: () => "Respondé brevemente." });
  const events = [];
  for await (const event of runtime.runTurn({ conversationId: "real", turnId: "real-image", text: "¿De qué color es la imagen adjunta?", files: [{ mediaType: "image/png", data: readFileSync(image).toString("base64") }], replyMode: "text", signal: AbortSignal.timeout(90_000) })) events.push(event);
  if (events.at(-1)?.type === "error") throw new Error(JSON.stringify(events.at(-1)));
  expect(events.at(-1)).toMatchObject({ type: "result" });
});

it.skipIf(process.env.CODEX_REAL_WEB_TEST !== "1")("uses official Codex web search through a subscription-backed completion", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-web-real-"));
  dirs.push(cwd);
  const runtime = new CodexRuntime({ binary: process.env.CODEX_BINARY ?? "codex", cwd, webSearch: true, systemPrompt: () => "Usá búsqueda web y citá la URL encontrada." });
  const events = [];
  for await (const event of runtime.runTurn({ conversationId: "real", turnId: "real-web", text: "Encontrá la documentación oficial de configuración de Codex sobre web_search.", replyMode: "text", signal: AbortSignal.timeout(90_000) })) events.push(event);
  if (events.at(-1)?.type === "error") throw new Error(JSON.stringify(events));
  const answer = events.filter((event) => event.type === "text_delta").map((event) => event.text).join("");
  expect(events.some((event) => event.type === "tool_start" && event.name === "web_search")).toBe(true);
  expect(answer).toMatch(/https?:\/\//);
}, 120_000);
