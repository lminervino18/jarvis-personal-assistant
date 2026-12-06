import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import { CodexAgentBackend, strictCodexOutputSchema } from "./codex-agent-backend.js";

function fakeAgent(kind: "fileChange" | "mcpToolCall" | "webSearch" | "imageView", failure?: { stage: "thread" | "turn" | "tool"; message: string }) {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-agent-fixture-"));
  const binary = join(cwd, "fake-codex");
  writeFileSync(binary, `#!/usr/bin/env node
const rl=require('node:readline').createInterface({input:process.stdin});
const send=(m)=>process.stdout.write(JSON.stringify(m)+'\\n');
const failure=${JSON.stringify(failure ?? null)};
rl.on('line',(line)=>{ const m=JSON.parse(line);
  if(m.method==='initialize') return send({id:m.id,result:{}});
  if(m.method==='initialized') return;
  if(m.method==='account/read') return send({id:m.id,result:{account:{type:'chatgpt'}}});
  if(m.method==='account/rateLimits/read') return send({id:m.id,result:{ordinaryUsageAllowed:true}});
  if(m.method==='model/list') return send({id:m.id,result:{data:[{model:'codex-fixture',isDefault:true}]}});
  if(m.method==='thread/start') return failure?.stage==='thread' ? send({id:m.id,error:{code:-32001,message:failure.message}}) : send({id:m.id,result:{thread:{id:'thread-1'}}});
  if(m.method==='turn/start') {
    send({id:m.id,result:{turn:{id:'turn-1'}}});
    if(failure?.stage==='turn') return send({method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'failed',error:{message:failure.message}}}});
    if(failure?.stage==='tool') {
      send({id:101,method:'item/tool/call',params:{threadId:'thread-1',turnId:'turn-1',namespace:'jarvis_dev',tool:'write_file',arguments:{path:'../outside.txt',content:'unsafe'}}});
      return send({method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
    }
    send({method:'item/started',params:{threadId:'thread-1',item:{type:'${kind}',id:'item-1'}}});
    send({method:'item/completed',params:{threadId:'thread-1',item:{type:'${kind}',id:'item-1',status:'failed'}}});
    send({method:'item/completed',params:{threadId:'thread-1',item:{type:'agentMessage',id:'item-2',text:'{"answer":"listo"}'}}});
    send({method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  }
});`);
  chmodSync(binary, 0o700);
  return { cwd, binary };
}

it.each(["fileChange", "mcpToolCall"] as const)("refuses an unsafe %s even when Codex reports a completed turn", async (kind) => {
  const { cwd, binary } = fakeAgent(kind);
  try {
    const backend = new CodexAgentBackend({ binary, timeoutMs: 10_000 });
    const result = await backend.run({ role: "executor", taskId: "fixture", prompt: "work", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: z.object({ answer: z.string() }), signal: new AbortController().signal });
    expect(result.error?.code).toBe("internal");
    expect(result.output).toBeUndefined();
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}, 120_000);

it("accepts official hosted web search for a Codex planner without enabling native shell tools", async () => {
  const { cwd, binary } = fakeAgent("webSearch");
  try {
    const backend = new CodexAgentBackend({ binary, timeoutMs: 10_000 });
    const result = await backend.run({ role: "planner", taskId: "fixture", prompt: "research", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: z.object({ answer: z.string() }), signal: new AbortController().signal });
    expect(result.output).toEqual({ answer: "listo" });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it("accepts a read-only image view notification during app review", async () => {
  const { cwd, binary } = fakeAgent("imageView");
  try {
    const backend = new CodexAgentBackend({ binary, timeoutMs: 10_000 });
    const result = await backend.run({ role: "reviewer", taskId: "fixture", prompt: "inspect", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: z.object({ answer: z.string() }), signal: new AbortController().signal });
    expect(result.output).toEqual({ answer: "listo" });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it.each(["thread", "turn"] as const)("classifies Codex %s errors without treating configuration defects as provider outages", async (stage) => {
  for (const [message, expected] of [["usage limit reached", "usage_limit"], ["invalid model configuration", "internal"]] as const) {
    const { cwd, binary } = fakeAgent("webSearch", { stage, message });
    try {
      const backend = new CodexAgentBackend({ binary, timeoutMs: 10_000 });
      const result = await backend.run({ role: "planner", taskId: "fixture", prompt: "work", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: z.object({ answer: z.string() }), signal: new AbortController().signal });
      expect(result.error?.code).toBe(expected);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  }
});

it("does not turn a failed JARVIS coding tool into a provider failover", async () => {
  const { cwd, binary } = fakeAgent("webSearch", { stage: "tool", message: "failed write" });
  try {
    const backend = new CodexAgentBackend({ binary, timeoutMs: 10_000 });
    const result = await backend.run({ role: "executor", taskId: "fixture", prompt: "work", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: z.object({ answer: z.string() }), signal: new AbortController().signal });
    expect(result.error?.code).toBe("internal");
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it("registers and executes a workflow-owned JARVIS dynamic tool through App Server", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-workflow-tool-"));
  const binary = join(cwd, "fake-codex");
  writeFileSync(binary, `#!/usr/bin/env node
const rl=require('node:readline').createInterface({input:process.stdin});
const send=(m)=>process.stdout.write(JSON.stringify(m)+'\\n');
let registered=false;
rl.on('line',(line)=>{ const m=JSON.parse(line);
  if(m.method==='initialize') return send({id:m.id,result:{}});
  if(m.method==='account/read') return send({id:m.id,result:{account:{type:'chatgpt'}}});
  if(m.method==='account/rateLimits/read') return send({id:m.id,result:{ordinaryUsageAllowed:true}});
  if(m.method==='model/list') return send({id:m.id,result:{data:[]}});
  if(m.method==='thread/start') { registered=m.params.dynamicTools[0].tools.some(t=>t.name==='pasos'); return send({id:m.id,result:{thread:{id:'thread-1'}}}); }
  if(m.method==='turn/start') {
    send({id:m.id,result:{turn:{id:'turn-1'}}});
    send({id:'tool-1',method:'item/tool/call',params:{threadId:'thread-1',turnId:'turn-1',namespace:'jarvis_dev',tool:registered?'pasos':'missing',arguments:{step:'working'}}});
    send({method:'item/completed',params:{threadId:'thread-1',item:{type:'agentMessage',text:'{"answer":"listo"}'}}});
    send({method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  }
});`, { mode: 0o700 });
  let invoked = 0;
  try {
    const backend = new CodexAgentBackend({ binary, timeoutMs: 10_000 });
    const result = await backend.run({ role: "executor", taskId: "fixture", prompt: "work", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: z.object({ answer: z.string() }), signal: new AbortController().signal, dynamicTools: [{ name: "pasos", description: "Progress", inputSchema: { type: "object", properties: { step: { type: "string" } }, required: ["step"] }, async invoke() { invoked++; return { success: true, contentItems: [{ type: "inputText", text: "updated" }] }; } }] });
    expect(invoked).toBe(1);
    expect(result.output).toEqual({ answer: "listo" });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it("allows a turn to succeed after a recoverable edit_file miss and a later passing verification command", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-recoverable-"));
  const binary = join(cwd, "fake-codex");
  const bwrap = join(cwd, "bwrap");
  writeFileSync(join(cwd, "note.txt"), "hello world\n");
  writeFileSync(bwrap, "#!/bin/sh\nfor last; do :; done\nsh -c \"$last\"\n", { mode: 0o700 });
  writeFileSync(binary, `#!/usr/bin/env node
const rl=require('node:readline').createInterface({input:process.stdin});
const send=(m)=>process.stdout.write(JSON.stringify(m)+'\\n');
rl.on('line',(line)=>{ const m=JSON.parse(line);
  if(m.method==='initialize') return send({id:m.id,result:{}});
  if(m.method==='account/read') return send({id:m.id,result:{account:{type:'chatgpt'}}});
  if(m.method==='account/rateLimits/read') return send({id:m.id,result:{ordinaryUsageAllowed:true}});
  if(m.method==='model/list') return send({id:m.id,result:{data:[]}});
  if(m.method==='thread/start') return send({id:m.id,result:{thread:{id:'thread-rec'}}});
  if(m.method==='turn/start') {
    send({id:m.id,result:{turn:{id:'turn-1'}}});
    send({id:'t1',method:'item/tool/call',params:{threadId:'thread-rec',turnId:'turn-1',namespace:'jarvis_dev',tool:'edit_file',arguments:{path:'note.txt',oldText:'missing-snippet',newText:'x'}}});
    send({id:'t2',method:'item/tool/call',params:{threadId:'thread-rec',turnId:'turn-1',namespace:'jarvis_dev',tool:'edit_file',arguments:{path:'note.txt',oldText:'world',newText:'cambalares'}}});
    send({id:'t3',method:'item/tool/call',params:{threadId:'thread-rec',turnId:'turn-1',namespace:'jarvis_dev',tool:'run_command',arguments:{command:'exit 1'}}});
    send({id:'t4',method:'item/tool/call',params:{threadId:'thread-rec',turnId:'turn-1',namespace:'jarvis_dev',tool:'run_command',arguments:{command:'echo verified'}}});
    send({method:'item/completed',params:{threadId:'thread-rec',item:{type:'agentMessage',text:'{"answer":"ok"}'}}});
    send({method:'turn/completed',params:{threadId:'thread-rec',turn:{id:'turn-1',status:'completed'}}});
  }
});`, { mode: 0o700 });
  const prevPath = process.env.PATH;
  process.env.PATH = `${cwd}:${prevPath ?? ""}`;
  try {
    const backend = new CodexAgentBackend({ binary, timeoutMs: 10_000 });
    const result = await backend.run({ role: "executor", taskId: "fixture-rec", prompt: "fix", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: z.object({ answer: z.string() }), signal: new AbortController().signal });
    expect(result.error).toBeUndefined();
    expect(result.output).toEqual({ answer: "ok" });
    expect(readFileSync(join(cwd, "note.txt"), "utf8")).toBe("hello cambalares\n");
  } finally { process.env.PATH = prevPath; rmSync(cwd, { recursive: true, force: true }); }
}, 30_000);

it.each([["executor", "invalid_output"], ["reviewer", undefined]] as const)("handles a failed probe correctly for a %s", async (role, expectedError) => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-failed-check-"));
  const binary = join(cwd, "fake-codex");
  const bwrap = join(cwd, "bwrap");
  writeFileSync(bwrap, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  writeFileSync(binary, `#!/usr/bin/env node
const rl=require('node:readline').createInterface({input:process.stdin});
const send=(m)=>process.stdout.write(JSON.stringify(m)+'\\n');
rl.on('line',(line)=>{ const m=JSON.parse(line);
  if(m.method==='initialize') return send({id:m.id,result:{}});
  if(m.method==='account/read') return send({id:m.id,result:{account:{type:'chatgpt'}}});
  if(m.method==='account/rateLimits/read') return send({id:m.id,result:{ordinaryUsageAllowed:true}});
  if(m.method==='model/list') return send({id:m.id,result:{data:[{model:'codex-fixture',isDefault:true}]}});
  if(m.method==='thread/start') return send({id:m.id,result:{thread:{id:'thread-1'}}});
  if(m.method==='turn/start') {
    send({id:m.id,result:{turn:{id:'turn-1'}}});
    send({id:'tool-1',method:'item/tool/call',params:{threadId:'thread-1',turnId:'turn-1',namespace:'jarvis_dev',tool:'run_command',arguments:{command:'false'}}});
    send({method:'item/completed',params:{threadId:'thread-1',item:{type:'agentMessage',text:'{"answer":"listo"}'}}});
    send({method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  }
});`, { mode: 0o700 });
  const path = process.env.PATH;
  process.env.PATH = `${cwd}:${path ?? ""}`;
  try {
    const backend = new CodexAgentBackend({ binary, timeoutMs: 10_000 });
    const result = await backend.run({ role, taskId: "fixture", prompt: "work", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: z.object({ answer: z.string() }), signal: new AbortController().signal });
    expect(result.error?.code).toBe(expectedError);
    expect(result.output).toEqual(expectedError ? undefined : { answer: "listo" });
  } finally { process.env.PATH = path; rmSync(cwd, { recursive: true, force: true }); }
}, 30_000);

it("makes optional schema fields strict-compatible for OpenAI and strips null optionals", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-strict-schema-"));
  const binary = join(cwd, "fake-codex");
  writeFileSync(binary, `#!/usr/bin/env node
const rl=require('node:readline').createInterface({input:process.stdin});
const send=(m)=>process.stdout.write(JSON.stringify(m)+'\\n');
rl.on('line',(line)=>{ const m=JSON.parse(line);
  if(m.method==='initialize') return send({id:m.id,result:{}});
  if(m.method==='account/read') return send({id:m.id,result:{account:{type:'chatgpt'}}});
  if(m.method==='account/rateLimits/read') return send({id:m.id,result:{ordinaryUsageAllowed:true}});
  if(m.method==='model/list') return send({id:m.id,result:{data:[]}});
  if(m.method==='thread/start') return send({id:m.id,result:{thread:{id:'thread-strict'}}});
  if(m.method==='turn/start') {
    const s = m.params.outputSchema;
    const valid = s.additionalProperties === false && Array.isArray(s.required) && s.required.includes('resumen') && s.required.includes('links');
    send({id:m.id,result:{turn:{id:'turn-1'}}});
    send({method:'item/completed',params:{threadId:'thread-strict',item:{type:'agentMessage',text:JSON.stringify({resumen: valid ? 'ok-strict' : 'bad-schema', links: null})}}});
    send({method:'turn/completed',params:{threadId:'thread-strict',turn:{id:'turn-1',status:'completed'}}});
  }
});`, { mode: 0o700 });
  try {
    const schema = z.object({ resumen: z.string(), links: z.array(z.object({ label: z.string(), path: z.string() })).optional() });
    const wired = strictCodexOutputSchema({ type: "object", properties: { resumen: { type: "string" }, links: { type: "array", items: { type: "object", properties: { label: { type: "string" } }, required: ["label"] } } }, required: ["resumen"] });
    expect(wired.required).toEqual(["resumen", "links"]);
    expect(wired.additionalProperties).toBe(false);
    const backend = new CodexAgentBackend({ binary, timeoutMs: 10_000 });
    const result = await backend.run({ role: "executor", taskId: "fixture-strict", prompt: "go", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: schema, signal: new AbortController().signal });
    expect(result.error).toBeUndefined();
    expect(result.output).toEqual({ resumen: "ok-strict" });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it("attaches image originals from input/ as localImage inputs for Codex executor turns", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-input-images-"));
  const binary = join(cwd, "fake-codex");
  mkdirSync(join(cwd, "input"), { recursive: true });
  writeFileSync(join(cwd, "input", "shield.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  writeFileSync(binary, `#!/usr/bin/env node
const rl=require('node:readline').createInterface({input:process.stdin});
const send=(m)=>process.stdout.write(JSON.stringify(m)+'\\n');
rl.on('line',(line)=>{ const m=JSON.parse(line);
  if(m.method==='initialize') return send({id:m.id,result:{}});
  if(m.method==='account/read') return send({id:m.id,result:{account:{type:'chatgpt'}}});
  if(m.method==='account/rateLimits/read') return send({id:m.id,result:{ordinaryUsageAllowed:true}});
  if(m.method==='model/list') return send({id:m.id,result:{data:[]}});
  if(m.method==='thread/start') return send({id:m.id,result:{thread:{id:'thread-img'}}});
  if(m.method==='turn/start') {
    const hasImg = Array.isArray(m.params.input) && m.params.input.some(i => i.type === 'localImage' && i.path.endsWith('shield.png'));
    send({id:m.id,result:{turn:{id:'turn-1'}}});
    send({method:'item/completed',params:{threadId:'thread-img',item:{type:'agentMessage',text:JSON.stringify({answer: hasImg ? 'saw-image' : 'no-image'})}}});
    send({method:'turn/completed',params:{threadId:'thread-img',turn:{id:'turn-1',status:'completed'}}});
  }
});`, { mode: 0o700 });
  try {
    const backend = new CodexAgentBackend({ binary, timeoutMs: 10_000 });
    const result = await backend.run({ role: "executor", taskId: "fixture-img", prompt: "inspect", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: z.object({ answer: z.string() }), signal: new AbortController().signal });
    expect(result.output).toEqual({ answer: "saw-image" });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it.skipIf(process.env.CODEX_REAL_AGENT_TEST !== "1")("returns a real schema-valid planner result on ChatGPT subscription", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-agent-real-"));
  try {
    const backend = new CodexAgentBackend({ binary: process.env.CODEX_BINARY ?? "codex", timeoutMs: 90_000 });
    const result = await backend.run({ role: "planner", taskId: "fixture", prompt: "Respondé en JSON con answer exactamente igual a listo.", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: z.object({ answer: z.literal("listo") }), signal: AbortSignal.timeout(90_000) });
    if (result.error) throw new Error(`${result.error.code}: ${result.error.message}`);
    expect(result.output).toEqual({ answer: "listo" });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}, 150_000);

it.skipIf(process.env.CODEX_REAL_AGENT_TEST !== "1")("edits and verifies a temporary repository as executor", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-executor-real-"));
  try {
    const items: string[] = [];
    const backend = new CodexAgentBackend({ binary: process.env.CODEX_BINARY ?? "codex", timeoutMs: 120_000, onItem: (kind) => items.push(kind) });
    const result = await backend.run({ role: "executor", taskId: "fixture-edit", prompt: "Creá el archivo fixture.txt con el contenido exacto LISTO seguido de un salto de línea. Verificalo leyendo el archivo. Respondé JSON con answer igual a listo.", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: z.object({ answer: z.literal("listo") }), signal: AbortSignal.timeout(120_000) });
    if (result.error) throw new Error(`${result.error.code}: ${result.error.message}; items=${items.join(",")}`);
    expect(result.output).toEqual({ answer: "listo" });
    if (!existsSync(join(cwd, "fixture.txt"))) throw new Error(`Codex produced no file; item types: ${items.join(",")}`);
    expect(readFileSync(join(cwd, "fixture.txt"), "utf8")).toBe("LISTO\n");
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}, 150_000);

it.skipIf(process.env.CODEX_REAL_EDIT_TEST !== "1")("uses search and exact edit tools in a real Codex coding turn", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-edit-real-"));
  try {
    writeFileSync(join(cwd, "fixture.ts"), "export const total = 41;\n");
    const items: string[] = [];
    const backend = new CodexAgentBackend({ binary: process.env.CODEX_BINARY ?? "codex", timeoutMs: 120_000, onItem: (kind) => items.push(kind) });
    const result = await backend.run({ role: "executor", taskId: "fixture-exact-edit", prompt: "Usá jarvis_dev.search_text para ubicar `total`. Luego usá jarvis_dev.edit_file para cambiar únicamente 41 por 42 en fixture.ts. Leé el archivo y respondé JSON con answer igual a listo. No uses comandos de shell.", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: z.object({ answer: z.literal("listo") }), signal: AbortSignal.timeout(120_000) });
    if (result.error) throw new Error(`${result.error.code}: ${result.error.message}; items=${items.join(",")}`);
    expect(items.some((kind) => kind === "dynamicToolCall:search_text")).toBe(true);
    expect(items.some((kind) => kind === "dynamicToolCall:edit_file")).toBe(true);
    expect(readFileSync(join(cwd, "fixture.ts"), "utf8")).toBe("export const total = 42;\n");
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}, 150_000);

it.skipIf(process.env.CODEX_REAL_AGENT_WEB_TEST !== "1")("uses official hosted web search in a real Codex planner turn", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-agent-web-real-"));
  try {
    const items: string[] = [];
    const backend = new CodexAgentBackend({ binary: process.env.CODEX_BINARY ?? "codex", timeoutMs: 120_000, onItem: (kind) => items.push(kind) });
    const result = await backend.run({ role: "planner", taskId: "fixture-web", prompt: "Usá la búsqueda web hospedada para encontrar el título de la página oficial https://developers.openai.com/codex/ y respondé JSON con answer como una frase breve que incluya Codex.", dirs: { cwd, readable: [], forbiddenRoot: cwd }, outputSchema: z.object({ answer: z.string().min(1) }), signal: AbortSignal.timeout(120_000) });
    if (result.error) throw new Error(`${result.error.code}: ${result.error.message}; items=${items.join(",")}`);
    expect(items).toContain("webSearch:started");
    expect(result.output).toMatchObject({ answer: expect.stringContaining("Codex") });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}, 150_000);
