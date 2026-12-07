import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AgentProviderHealth } from "../tasks/provider-health.js";
import { agentProviderView, CodexAccountMonitor, codexUsageSnapshot } from "./provider-routes.js";

it("shows only official Codex windows, plan and credit balance when supplied", () => {
  const snapshot = codexUsageSnapshot({ type: "chatgpt", email: "owner@example.test" }, {
    ordinaryUsageAllowed: true,
    rateLimitsByLimitId: { codex: { planType: "plus", primary: { usedPercent: 37, windowDurationMins: 300, resetsAt: 1_800_000_000 }, secondary: null, credits: { hasCredits: true, unlimited: false, balance: "12.50" } } },
  }, "2026-12-03T10:00:00Z");
  expect(snapshot).toMatchObject({ plan: "plus", ordinaryUsageAllowed: true, credits: { hasCredits: true, unlimited: false, balance: "12.50" }, windows: [{ bucket: "codex", name: "primary", usedPercent: 37 }] });
});

it("does not invent missing Codex credit or quota data", () => {
  const snapshot = codexUsageSnapshot({ type: "chatgpt" }, undefined, "2026-12-03T10:00:00Z");
  expect(snapshot).toMatchObject({ connected: true, plan: null, windows: [] });
  expect(snapshot).not.toHaveProperty("credits");
  expect(snapshot).not.toHaveProperty("ordinaryUsageAllowed");
});

it("does not present another meter's credits as Codex credits", () => {
  const snapshot = codexUsageSnapshot({ type: "chatgpt" }, { ordinaryUsageAllowed: false, rateLimitsByLimitId: { codex: { credits: null }, research: { credits: { hasCredits: true, balance: "80" } } } }, "2026-12-03T10:00:00Z");
  expect(snapshot).not.toHaveProperty("credits");
});

it("retains the timestamped last Codex usage rather than reporting fake disconnection on a monitor outage", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-usage-"));
  try {
    const binary = join(cwd, "fake-codex");
    writeFileSync(binary, `#!/usr/bin/env node
const fs=require('node:fs');
if(fs.existsSync('${join(cwd, "offline")}')) process.exit(1);
const rl=require('node:readline').createInterface({input:process.stdin});
rl.on('line',(line)=>{ const msg=JSON.parse(line); if(msg.method==='initialized') return;
if(msg.method==='initialize') process.stdout.write(JSON.stringify({id:msg.id,result:{}})+'\\n');
if(msg.method==='account/read') process.stdout.write(JSON.stringify({id:msg.id,result:{account:{type:'chatgpt',email:'owner@example.test'}}})+'\\n');
if(msg.method==='account/rateLimits/read') process.stdout.write(JSON.stringify({id:msg.id,result:{ordinaryUsageAllowed:true,rateLimits:{primary:{usedPercent:37}}}})+'\\n'); });`);
    chmodSync(binary, 0o700);
    const monitor = new CodexAccountMonitor(binary, cwd);
    const first = await monitor.read(true);
    expect(first).toMatchObject({ connected: true, windows: [{ usedPercent: 37 }] });
    expect(first).not.toHaveProperty("stale");
    writeFileSync(join(cwd, "offline"), "1");
    expect(await monitor.read(true)).toMatchObject({ ...first, stale: true });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it("closes the Codex login child when device authorization cannot start", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jarvis-codex-login-error-"));
  try {
    const binary = join(cwd, "fake-codex");
    writeFileSync(binary, `#!/usr/bin/env node
const fs=require('node:fs');
fs.writeFileSync(${JSON.stringify(join(cwd, "pid"))},String(process.pid));
const rl=require('node:readline').createInterface({input:process.stdin});
rl.on('line',(line)=>{ const msg=JSON.parse(line); if(msg.method==='initialized') return;
if(msg.method==='initialize') process.stdout.write(JSON.stringify({id:msg.id,result:{}})+'\\n');
if(msg.method==='account/login/start') process.stdout.write(JSON.stringify({id:msg.id,error:{code:-32001,message:'device login unavailable'}})+'\\n'); });`);
    chmodSync(binary, 0o700);
    await expect(new CodexAccountMonitor(binary, cwd).startLogin()).rejects.toThrow("device login unavailable");
    const pid = Number(readFileSync(join(cwd, "pid"), "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it("shows the providers the agent runner skips, and nothing once their cooldown is over", () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-agent-view-"));
  try {
    const path = join(dir, "state.json");
    expect(agentProviderView(path, 0)).toEqual({});
    new AgentProviderHealth(path, () => 0).failed("claude", "auth");
    expect(agentProviderView(path, 1_000)).toEqual({ claude: { retryAt: new Date(300_000).toISOString(), lastError: "auth" } });
    expect(agentProviderView(path, 300_000)).toEqual({});
    expect(agentProviderView(undefined)).toEqual({});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
