import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { iosRecovery } from "./ios-recovery.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function setup(attempt = 1) {
  const dir = mkdtempSync(join(tmpdir(), "ios-recovery-"));
  dirs.push(dir);
  const run = { id: 8, run_number: 51, run_attempt: attempt, status: "completed", conclusion: "failure", updated_at: new Date(0).toISOString() };
  const job = { id: 9, name: "simulator", steps: [] as unknown[], conclusion: "cancelled" };
  const note = { message: "The job was not acquired by Runner of type hosted even after multiple attempts" };
  const token = vi.fn((): string | undefined => "fixture");
  const post = vi.fn((url: string) => new Response(url, { status: 201 }));
  const notify = vi.fn(() => true);
  const connected = vi.fn(() => "first");
  const request: typeof fetch = async (url, init) => {
    if (init?.method === "POST") {
      return post(String(url));
    }
    expect(init?.headers).not.toHaveProperty("Authorization");
    if (String(url).endsWith("/annotations")) return Response.json([note]);
    if (String(url).endsWith("/jobs")) return Response.json({ total_count: 2, jobs: [job, { ...job, id: 10, name: "archive", conclusion: "success" }] });
    return Response.json({ workflow_runs: [run] });
  };
  const tick = (minutes: number) => iosRecovery(join(dir, "state"), token, notify, request, connected)(new Date(minutes * 60_000));
  return { dir, tick, post, notify, job, note, run, token, connected };
}

it.each([
  [1, 30],
  [2, 120],
  [3, 360],
])("backs off at attempt %i and remembers the request across restarts", async (attempt, delay) => {
  const { tick, post } = setup(attempt);
  await tick(delay - 1);
  expect(post).not.toHaveBeenCalled();
  await tick(delay);
  await tick(delay + 15);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/runs\/8\/rerun-failed-jobs$/));
});

it("reruns when GitHub marks the whole workflow cancelled due to an unacquired Mac runner", async () => {
  const { run, tick, post, notify } = setup(1);
  run.conclusion = "cancelled";
  await tick(30);
  expect(post).toHaveBeenCalledTimes(1);
  expect(notify).not.toHaveBeenCalled();
});

it("resumes after GitHub reconnects without repeating the notice", async () => {
  const { token, tick, notify, post } = setup();
  token.mockReturnValue(undefined);
  await tick(30);
  await tick(45);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(post).not.toHaveBeenCalled();
  token.mockReturnValue("fixture");
  await tick(60);
  expect(post).toHaveBeenCalledTimes(1);
});

it("handles omitted or skipped placeholder steps and respects rate limits", async () => {
  const { job, post, tick } = setup();
  job.steps = [{ name: "Set up job", conclusion: null }, { name: "Skip", conclusion: "skipped" }];
  post.mockReturnValueOnce(new Response(null, { status: 429, headers: { "retry-after": "3600" } }));
  await tick(30);
  await tick(60);
  expect(post).toHaveBeenCalledTimes(1);
  Reflect.deleteProperty(job, "steps");
  await tick(90);
  expect(post).toHaveBeenCalledTimes(2);
});

it("waits for a new connection after a 401", async () => {
  const { post, tick, connected, notify } = setup();
  post.mockReturnValueOnce(new Response(null, { status: 401 }));
  await tick(30);
  await tick(60);
  expect(post).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledTimes(1);
  connected.mockReturnValue("second");
  await tick(75);
  expect(post).toHaveBeenCalledTimes(2);
});

it("recovers from a truncated retry file", async () => {
  const { dir, tick, post } = setup();
  writeFileSync(join(dir, "state.retry"), "{");
  await tick(30);
  expect(post).toHaveBeenCalledTimes(1);
});

it("reports each rejected connection once even on the same attempt", async () => {
  const { tick, post, notify, connected } = setup();
  post.mockImplementation(() => new Response(null, { status: 401 }));
  await tick(30);
  connected.mockReturnValue("second");
  await tick(45);
  await tick(60);
  expect(notify).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenCalledTimes(2);
});

it("reports exhaustion once", async () => {
  const { tick, post, notify } = setup(4);
  await tick(800);
  await tick(900);
  expect(post).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledTimes(1);
});

it("does not rerun started tests, unrelated failures or manual cancellations", async () => {
  const { tick, run, job, note, post, notify } = setup();
  run.conclusion = "cancelled";
  note.message = "The operation was canceled.";
  await tick(60);
  expect(notify).not.toHaveBeenCalled();
  run.id++;
  run.conclusion = "failure";
  note.message = "The job was not acquired by Runner of type hosted even after multiple attempts";
  job.steps = [{ name: "Walk through the app", conclusion: "failure" }];
  await tick(70);
  expect(notify).toHaveBeenCalledTimes(1);
  run.id++;
  job.steps = [];
  note.message = "unknown failure";
  await tick(80);
  expect(notify).toHaveBeenCalledTimes(2);
  expect(post).not.toHaveBeenCalled();
});
