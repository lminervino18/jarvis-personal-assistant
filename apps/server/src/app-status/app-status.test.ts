import { describe, expect, it } from "vitest";
import { AppStatusSource, jobState } from "./app-status.js";

const run = (over: Record<string, unknown>) => ({
  id: 1,
  run_number: 42,
  head_sha: "0123456789abcdef0123456789abcdef01234567",
  head_branch: "main",
  display_title: "feat(ios): widget",
  status: "queued",
  conclusion: null,
  html_url: "https://github.com/x/y/actions/runs/1",
  created_at: "2026-12-21T10:00:00Z",
  updated_at: "2026-12-21T10:01:00Z",
  ...over,
});
const job = (over: Record<string, unknown>) => ({ name: "simulator", status: "queued", conclusion: null, created_at: "2026-12-21T10:00:05Z", started_at: null, ...over });

function fakeGithub(runs: unknown[], jobs: unknown[]): typeof fetch {
  return (async (url: string) => {
    const body = url.includes("/jobs") ? { jobs } : { workflow_runs: runs };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
}

describe("AppStatusSource", () => {
  it("says a queued job is searching for a Mac and since when", async () => {
    const source = new AppStatusSource(() => undefined, fakeGithub([run({})], [job({}), job({ name: "archive" })]));
    const status = await source.read();
    expect(status.iphone.runs[0]).toMatchObject({ number: 42, sha: "0123456789".slice(0, 7), state: "searching" });
    expect(status.iphone.runs[0]?.jobs[0]).toEqual({ name: "Pruebas en el simulador", state: "searching", since: "2026-12-21T10:00:05Z" });
    expect(status.githubConnected).toBe(false);
    expect(status.testflight).toBeUndefined();
  });

  it("says testing once a Mac took the job, and the verdict when it finished", async () => {
    const testing = await new AppStatusSource(() => "t", fakeGithub([run({ status: "in_progress" })], [job({ status: "in_progress" })])).read();
    expect(testing.iphone.runs[0]?.state).toBe("testing");
    const done = await new AppStatusSource(() => "t", fakeGithub([run({ status: "completed", conclusion: "failure" })], [])).read();
    expect(done.iphone.runs[0]?.state).toBe("failed");
    expect(done.testflight?.runs).toHaveLength(1);
  });

  it("answers from its cache for a few seconds and survives GitHub failing", async () => {
    let calls = 0;
    let now = 0;
    const flaky = (async () => {
      calls += 1;
      return new Response("no", { status: 500 });
    }) as unknown as typeof fetch;
    const source = new AppStatusSource(() => undefined, flaky, () => now);
    expect((await source.read()).iphone).toEqual({ runs: [], trouble: "unavailable" });
    const before = calls;
    await source.read();
    expect(calls).toBe(before);
    now = 60_000;
    await source.read();
    expect(calls).toBeGreaterThan(before);
  });

  it("shares one reading between clients that ask together", async () => {
    let calls = 0;
    const counting = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    const source = new AppStatusSource(() => undefined, counting);
    await Promise.all([source.read(), source.read()]);
    expect(calls).toBe(2);
  });

  it("tells a rate limit and a refused token apart from an empty list, and keeps the token to itself", async () => {
    const seen: string[] = [];
    const refuse = (status: number, headers: Record<string, string> = {}) =>
      (async (_url: string, init: RequestInit) => {
        seen.push(JSON.stringify(init.headers));
        return new Response("{}", { status, headers });
      }) as unknown as typeof fetch;
    const limited = await new AppStatusSource(() => undefined, refuse(403, { "x-ratelimit-remaining": "0" })).read();
    expect(limited.iphone).toEqual({ runs: [], trouble: "limit" });
    const denied = await new AppStatusSource(() => "the-test-token", refuse(401)).read();
    expect(denied.iphone.trouble).toBe("auth");
    expect(JSON.stringify(denied)).not.toContain("the-test-token");
    expect(seen.some((headers) => headers.includes("Bearer the-test-token"))).toBe(true);
  });

  it("knows a failed run never got a Mac, and retries only that run with the owner's token", async () => {
    const posts: { url: string; auth: string }[] = [];
    const github = (async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push({ url, auth: JSON.stringify(init.headers) });
        return new Response(null, { status: 201 });
      }
      const body = url.includes("/jobs") ? { jobs: [job({ status: "completed", conclusion: "cancelled", steps: [] })] } : { workflow_runs: [run({ id: 9, status: "completed", conclusion: "failure", run_attempt: 2 })] };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const source = new AppStatusSource(() => "the-test-token", github);
    expect((await source.read()).iphone.runs[0]).toMatchObject({ id: 9, attempt: 2, noMac: true, state: "failed" });
    expect(await source.retry()).toBe("started");
    expect(posts[0]?.url).toContain("/actions/runs/9/rerun-failed-jobs");
    expect(posts[0]?.auth).toContain("Bearer the-test-token");
    expect(await new AppStatusSource(() => undefined, github).retry()).toBe("no_token");
  });

  it("does not call a run without jobs a missing Mac, and treats an already running retry as started", async () => {
    const empty = (async (url: string) => new Response(JSON.stringify(url.includes("/jobs") ? { jobs: [] } : { workflow_runs: [run({ status: "completed", conclusion: "failure" })] }), { status: 200 })) as unknown as typeof fetch;
    expect((await new AppStatusSource(() => "t", empty).read()).iphone.runs[0]?.noMac).toBeUndefined();
    const running = (async (url: string, init?: RequestInit) => (init?.method === "POST" ? new Response(null, { status: 409 }) : new Response(JSON.stringify(url.includes("/jobs") ? { jobs: [] } : { workflow_runs: [run({ status: "completed", conclusion: "failure" })] }), { status: 200 }))) as unknown as typeof fetch;
    expect(await new AppStatusSource(() => "t", running).retry()).toBe("started");
  });

  it("does not retry what is not failed", async () => {
    const source = new AppStatusSource(() => "t", fakeGithub([run({ status: "in_progress" })], [job({ status: "in_progress" })]));
    expect(await source.retry()).toBe("nothing_to_retry");
  });

  it("maps job outcomes", () => {
    expect(jobState("completed", "success")).toBe("passed");
    expect(jobState("completed", "cancelled")).toBe("cancelled");
    expect(jobState("completed", "failure")).toBe("failed");
    expect(jobState("in_progress", null)).toBe("testing");
    expect(jobState("queued", null)).toBe("searching");
  });
});
