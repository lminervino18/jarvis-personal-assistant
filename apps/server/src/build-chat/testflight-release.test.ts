import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { testflightRelease } from "./testflight-release.js";

const SHA = "445d3f0".padEnd(40, "a");
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function setup(dispatchStatus = 204) {
  const dir = mkdtempSync(join(tmpdir(), "testflight-release-"));
  dirs.push(dir);
  const run = { id: 7, run_number: 52, head_sha: SHA, status: "completed", conclusion: "success" as string | null };
  const token = vi.fn((): string | undefined => "fixture-token");
  const dispatches: { url: string; body: unknown; auth: unknown }[] = [];
  const status = { dispatch: dispatchStatus };
  const request: typeof fetch = async (url, init) => {
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer fixture-token");
    if (init?.method === "POST") {
      dispatches.push({ url: String(url), body: JSON.parse(String(init.body)), auth: headers.Authorization });
      return new Response(null, { status: status.dispatch });
    }
    expect(String(url)).toContain("/jarvis-personal-assistant/actions/workflows/ios.yml/runs?branch=main");
    return Response.json({ workflow_runs: [run] });
  };
  const send = testflightRelease(join(dir, "state"), token, request);
  return { send, run, token, dispatches, status, dir, request };
}

it("sends the newest green build of main to the signing workflow once, with its commit", async () => {
  const { send, dispatches, dir, token, request } = setup();
  expect(await send()).toEqual({ build: 52, status: 204 });
  expect(await send()).toBeUndefined();
  expect(await testflightRelease(join(dir, "state"), token, request)()).toBeUndefined();
  expect(dispatches).toEqual([
    { url: "https://api.github.com/repos/lminervino18/jarvis-signing/actions/workflows/testflight.yml/dispatches", body: { ref: "main", inputs: { sha: SHA, upload: "true" } }, auth: "Bearer fixture-token" },
  ]);
});

it("leaves running and failed builds alone", async () => {
  const { send, run, dispatches } = setup();
  run.status = "in_progress";
  run.conclusion = null;
  expect(await send()).toBeUndefined();
  run.status = "completed";
  run.conclusion = "failure";
  expect(await send()).toBeUndefined();
  expect(dispatches).toEqual([]);
});

it("tries again later when GitHub is down or the login expired, but not when it refuses for good", async () => {
  const { send, status, dispatches } = setup(503);
  expect(await send()).toBeUndefined();
  status.dispatch = 401;
  expect(await send()).toBeUndefined();
  status.dispatch = 404;
  expect(await send()).toEqual({ build: 52, status: 404 });
  expect(await send()).toBeUndefined();
  expect(dispatches).toHaveLength(3);
});

it("does nothing without the GitHub connection", async () => {
  const { send, token, dispatches } = setup();
  token.mockReturnValue(undefined);
  expect(await send()).toBeUndefined();
  expect(dispatches).toEqual([]);
});
