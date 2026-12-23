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
  const jobs = { archive: "success" as string | null, simulator: "cancelled" as string | null };
  const request: typeof fetch = async (url, init) => {
    const headers = init?.headers as Record<string, string>;
    if (String(url).includes("/jobs")) return Response.json({ jobs: [{ name: "simulator", conclusion: jobs.simulator }, { name: "archive", conclusion: jobs.archive }] });
    expect(headers.Authorization).toBe("Bearer fixture-token");
    if (init?.method === "POST") {
      dispatches.push({ url: String(url), body: JSON.parse(String(init.body)), auth: headers.Authorization });
      return new Response(null, { status: status.dispatch });
    }
    expect(String(url)).toContain("/jarvis-personal-assistant/actions/workflows/ios.yml/runs?branch=main");
    return Response.json({ workflow_runs: [run] });
  };
  const send = testflightRelease(join(dir, "state"), token, request);
  return { send, run, token, dispatches, status, dir, request, jobs };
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

it("leaves builds whose archive is not ready alone", async () => {
  const { send, run, dispatches, jobs } = setup();
  run.status = "in_progress";
  run.conclusion = null;
  jobs.archive = null;
  expect(await send()).toBeUndefined();
  run.status = "completed";
  run.conclusion = "failure";
  jobs.archive = "failure";
  expect(await send()).toBeUndefined();
  expect(dispatches).toEqual([]);
});

it("sends a build as soon as its archive is ready, while the simulator tests still run", async () => {
  const { send, run, dispatches, jobs } = setup();
  run.status = "in_progress";
  run.conclusion = null;
  jobs.simulator = null;
  expect(await send()).toEqual({ build: 52, status: 204 });
  expect(dispatches).toHaveLength(1);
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

it("sends a build whose archive is ready even when its simulator tests were cancelled for lack of a Mac", async () => {
  const { send, run, dispatches } = setup();
  run.conclusion = "cancelled";
  expect(await send()).toEqual({ build: 52, status: 204 });
  expect(dispatches).toHaveLength(1);
});

it("sends a build whose simulator tests failed, since they no longer hold the upload", async () => {
  const { send, run, jobs, dispatches } = setup();
  run.conclusion = "failure";
  jobs.simulator = "failure";
  expect(await send()).toEqual({ build: 52, status: 204 });
  expect(dispatches).toHaveLength(1);
});
