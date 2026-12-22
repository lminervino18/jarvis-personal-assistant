import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AccountApiSpool, accountRefusal, answerAccountRequests } from "./account-api.js";

const dirs: string[] = [];
const at = new Date("2026-12-22T03:00:00Z");

function spoolDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-account-api-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("calls to the owner's accounts", () => {
  it("makes the call with the stored token and never gives the token back", async () => {
    const dir = spoolDir();
    const spool = new AccountApiSpool(dir);
    expect(spool.available()).toBe(true);
    const request = spool.submit({ id: "6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a40", service: "vercel", method: "POST", path: "/v2/domains/example.com/records", body: { name: "estudio", type: "A", value: "203.0.113.7" } }, at);
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchFn = (async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ uid: "rec_1", echo: "fixture-vercel-token" }), { status: 200 });
    }) as unknown as typeof fetch;
    await answerAccountRequests(dir, { token: () => "fixture-vercel-token", vercelTeam: () => "team_fixture", fetch: fetchFn, now: () => at });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.vercel.com/v2/domains/example.com/records?teamId=team_fixture");
    expect((calls[0]?.init.headers as Record<string, string>).authorization).toBe("Bearer fixture-vercel-token");
    const result = spool.result(request.id);
    expect(result).toMatchObject({ ok: true });
    expect(result?.output).toContain("HTTP 200");
    expect(result?.output).not.toContain("fixture-vercel-token");
    expect(readdirSync(join(dir, "requests"))).toEqual([]);
    await answerAccountRequests(dir, { token: () => "fixture-vercel-token", vercelTeam: () => undefined, fetch: fetchFn });
    expect(calls).toHaveLength(1);
    spool.forget(request.id);
    expect(spool.result(request.id)).toBeUndefined();
  });

  it("says when the account is not connected or the service refuses", async () => {
    const dir = spoolDir();
    const spool = new AccountApiSpool(dir);
    spool.available();
    const missing = spool.submit({ id: "6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a41", service: "github", method: "GET", path: "/user" }, at);
    await answerAccountRequests(dir, { token: () => undefined, vercelTeam: () => undefined });
    expect(spool.result(missing.id)).toMatchObject({ ok: false, output: "GitHub no está conectado en JARVIS." });
    const refused = spool.submit({ id: "6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a42", service: "github", method: "PATCH", path: "/repos/owner/old", body: { name: "new" } }, at);
    await answerAccountRequests(dir, { token: () => "fixture-github-token", vercelTeam: () => undefined, fetch: (async () => new Response('{"message":"Not Found"}', { status: 404 })) as unknown as typeof fetch });
    expect(spool.result(refused.id)).toMatchObject({ ok: false, output: 'HTTP 404\n{"message":"Not Found"}' });
  });

  it("never buys a domain or deletes a whole repository, project or domain", () => {
    expect(accountRefusal({ service: "vercel", method: "POST", path: "/v5/domains/buy" })).toMatch(/Lorenzo/);
    expect(accountRefusal({ service: "vercel", method: "POST", path: "/v1/registrar/domains/example.com/renew?teamId=x" })).toMatch(/Lorenzo/);
    expect(accountRefusal({ service: "github", method: "DELETE", path: "/repos/owner/name" })).toMatch(/repositorio/);
    expect(accountRefusal({ service: "vercel", method: "DELETE", path: "/v9/projects/prj_1" })).toMatch(/proyecto/);
    expect(accountRefusal({ service: "vercel", method: "DELETE", path: "/v2/domains/example.com/records/rec_1" })).toBeUndefined();
    expect(accountRefusal({ service: "github", method: "PATCH", path: "/repos/owner/name" })).toBeUndefined();
    expect(accountRefusal({ service: "vercel", method: "GET", path: "/v1/registrar/domains/example.com/price" })).toBeUndefined();
  });
});
