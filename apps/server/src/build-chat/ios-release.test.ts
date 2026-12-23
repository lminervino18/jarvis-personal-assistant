import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AzurePipelines, azureSettings, monthStart } from "./azure-pipelines.js";
import { IosRelease } from "./ios-release.js";

const SHA = "a".repeat(40);
const env = { AZURE_DEVOPS_ORG: "acme", AZURE_DEVOPS_PROJECT: "jarvis", AZURE_DEVOPS_PAT: "secret", AZURE_DEVOPS_BUILD_PIPELINE: "3", AZURE_DEVOPS_SIGN_PIPELINE: "4" };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function fakeFetch(routes: Record<string, (init?: RequestInit) => Response>, calls: { url: string; init?: RequestInit }[] = []) {
  const request = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const key = Object.keys(routes).find((route) => url.includes(route));
    if (!key) return json({}, 404);
    return routes[key]!(init);
  }) as typeof fetch;
  return { request, calls };
}

describe("azureSettings", () => {
  it("needs every value and refuses names that could change the URL", () => {
    expect(azureSettings(env)).toMatchObject({ organization: "acme", buildPipeline: 3 });
    expect(azureSettings({ ...env, AZURE_DEVOPS_PAT: undefined })).toBeUndefined();
    expect(azureSettings({ ...env, AZURE_DEVOPS_ORG: "a/../b" })).toBeUndefined();
    expect(azureSettings({ ...env, AZURE_DEVOPS_SIGN_PIPELINE: "x" })).toBeUndefined();
  });
});

describe("AzurePipelines", () => {
  const settings = azureSettings(env)!;
  const build = { id: 9, buildNumber: "20261221.1", status: "completed", result: "failed", queueTime: "2026-12-21T10:00:00Z", startTime: "2026-12-21T10:02:00Z", finishTime: "2026-12-21T10:12:30Z", sourceVersion: SHA };

  it("reports stages, waits and errors from the timeline", async () => {
    const { request } = fakeFetch({
      "build/builds/9/timeline": () =>
        json({
          records: [
            { id: "s", type: "Stage", name: "Build", state: "completed", result: "failed", startTime: "2026-12-21T10:02:00Z", finishTime: "2026-12-21T10:12:00Z", order: 1 },
            { id: "t", parentId: "s", type: "Task", name: "Archive", state: "completed", result: "failed", startTime: "2026-12-21T10:05:00Z", finishTime: "2026-12-21T10:12:00Z", order: 2, issues: [{ type: "error", message: "boom" }, { type: "warning", message: "meh" }] },
          ],
        }),
      "build/builds/9?": () => json(build),
    });
    const status = await new AzurePipelines(settings, request).status(9);
    expect(status).toMatchObject({ state: "completed", result: "failed", waitSeconds: 120, runSeconds: 630 });
    expect(status.steps.map((step) => [step.name, step.seconds])).toEqual([["Build", 600], ["Archive", 420]]);
    expect(status.errors).toEqual([{ step: "Archive", message: "boom" }]);
  });

  it("sends the PAT as basic auth and queues the exact commit", async () => {
    const { request, calls } = fakeFetch({ "pipelines/3/runs": () => json({ id: 9 }), "build/builds/9?": () => json({ ...build, status: "notStarted" }) });
    await new AzurePipelines(settings, request).queueBuild(SHA);
    expect(calls[0]!.init?.headers).toMatchObject({ Authorization: `Basic ${Buffer.from(":secret").toString("base64")}` });
    expect(JSON.parse(String(calls[0]!.init?.body)).resources.repositories.self.version).toBe(SHA);
  });

  it("cancels only what is still running", async () => {
    const { request, calls } = fakeFetch({ "build/builds/9?": (init) => (init?.method === "PATCH" ? json({}) : json({ ...build, status: "inProgress" })) });
    expect(await new AzurePipelines(settings, request).cancel(9)).toBe("cancelling");
    expect(calls.some((call) => call.init?.method === "PATCH")).toBe(true);
    const done = fakeFetch({ "build/builds/9?": () => json(build) });
    expect(await new AzurePipelines(settings, done.request).cancel(9)).toBe("completed");
    expect(done.calls.some((call) => call.init?.method === "PATCH")).toBe(false);
  });

  it("adds up the month's finished runs by rounded-up minutes", async () => {
    const { request } = fakeFetch({ "build/builds?": () => json({ value: [build, { ...build, id: 10, finishTime: "2026-12-21T10:03:01Z" }] }) });
    const usage = await new AzurePipelines(settings, request).usage(new Date("2026-12-21T12:00:00Z"));
    expect(usage).toMatchObject({ month: "2026-12", runs: 4, minutes: 2 * (11 + 2), freeMinutes: 1800 });
    expect(monthStart(new Date("2026-12-21T12:00:00Z"))).toBe("2026-12-01T00:00:00.000Z");
  });

  it("keeps only the end of a log", async () => {
    const { request } = fakeFetch({
      "timeline": () => json({ records: [{ id: "t", type: "Task", name: "Archive", result: "failed", log: { id: 7 } }] }),
      "logs/7": () => new Response("x".repeat(9000)),
    });
    const log = await new AzurePipelines(settings, request).log(9);
    expect(log?.step).toBe("Archive");
    expect(log?.text).toHaveLength(6000);
  });
});

describe("IosRelease", () => {
  function release(routes: Record<string, (init?: RequestInit) => Response>, withAzure = true) {
    const { request, calls } = fakeFetch(routes);
    const azure = withAzure ? new AzurePipelines(azureSettings(env)!, request) : undefined;
    const file = join(mkdtempSync(join(tmpdir(), "ios-")), "state.json");
    return { ios: new IosRelease(file, () => azure, () => "gh-token", request), calls };
  }
  const head = { "commits?sha=main&per_page=1": () => json([{ sha: SHA }]) };
  const noGithubRuns = { "workflows/ios.yml/runs": () => json({ workflow_runs: [] }) };
  const azureIdle = { "statusFilter=notStarted,inProgress": () => json({ value: [] }) };

  it("starts on GitHub and refuses Azure when it is not connected", async () => {
    const { ios } = release({}, false);
    expect(ios.provider()).toBe("github");
    expect((await ios.setProvider("azure")).ok).toBe(false);
  });

  it("changes the default only after GitHub turned its own trigger off", async () => {
    const bad = release({ "ios.yml/disable": () => json({}, 500) });
    expect((await bad.ios.setProvider("azure")).ok).toBe(false);
    expect(bad.ios.provider()).toBe("github");
    const good = release({ "ios.yml/disable": () => new Response(null, { status: 204 }) });
    expect((await good.ios.setProvider("azure")).ok).toBe(true);
    expect(good.ios.provider()).toBe("azure");
  });

  it("queues Azure once per commit and refuses it while GitHub builds the same change", async () => {
    const free = release({ ...head, ...noGithubRuns, ...azureIdle, "pipelines/3/runs": () => json({ id: 9 }), "build/builds/9?": () => json({ id: 9, status: "notStarted", tags: [] }) });
    expect(await free.ios.requestBuild("azure")).toMatchObject({ ok: true, provider: "azure", id: 9, sha: SHA });
    const busy = release({ ...head, "workflows/ios.yml/runs": () => json({ workflow_runs: [{ id: 5, run_number: 70, head_sha: SHA, status: "in_progress", conclusion: null, html_url: "u" }] }) });
    const refused = await busy.ios.requestBuild("azure");
    expect(refused.ok).toBe(false);
    expect(busy.calls.some((call) => call.url.includes("pipelines/3/runs"))).toBe(false);
  });

  it("refuses GitHub while Azure builds the same commit, and dispatches it otherwise", async () => {
    const busy = release({ ...head, ...noGithubRuns, "statusFilter=notStarted,inProgress": () => json({ value: [{ id: 9, sourceVersion: SHA, tags: [] }] }) });
    expect((await busy.ios.requestBuild("github")).ok).toBe(false);
    const free = release({ ...head, ...noGithubRuns, ...azureIdle, "ios.yml/dispatches": () => new Response(null, { status: 204 }) });
    expect(await free.ios.requestBuild("github")).toMatchObject({ ok: true, provider: "github" });
  });

  it("sends each new iOS commit to Azure once, only when Azure is the default", async () => {
    let iosHead = SHA;
    const routes = { "path=apps%2Fios": () => json([{ sha: iosHead }]), ...head, ...noGithubRuns, ...azureIdle, "ios.yml/disable": () => new Response(null, { status: 204 }), "pipelines/3/runs": () => json({ id: 9 }), "build/builds/9?": () => json({ id: 9, tags: [] }) };
    const { ios, calls } = release(routes);
    expect(await ios.auto()).toBeUndefined();
    await ios.setProvider("azure");
    expect(await ios.auto()).toBeUndefined();
    iosHead = "b".repeat(40);
    expect(await ios.auto()).toMatchObject({ id: 9 });
    expect(await ios.auto()).toBeUndefined();
    expect(calls.filter((call) => call.url.includes("pipelines/3/runs"))).toHaveLength(1);
  });

  it("tells the owner once when the signing pipeline tags a build, and not about old ones", async () => {
    const tagged = (id: number) => ({ id, buildNumber: String(id), tags: ["testflight-ready", `build-${id + 100}`] });
    let builds = [tagged(1)];
    const { ios } = release({ "tagFilters=testflight-ready": () => json({ value: builds }) });
    const messages: string[] = [];
    const notify = (message: string) => (messages.push(message), true);
    expect(await ios.notifyReady(notify)).toBe(0);
    builds = [tagged(2), tagged(1)];
    expect(await ios.notifyReady(notify)).toBe(1);
    expect(await ios.notifyReady(notify)).toBe(0);
    expect(messages).toEqual(["La build 102 de la app ya está en TestFlight (compilada con Azure Pipelines)."]);
  });

  it("queues a short Apple check for an uploaded build, spaced out, and stops when it is ready or after eight tries", async () => {
    const now = Date.parse("2026-12-21T12:00:00Z");
    const uploaded = { id: 20, tags: ["uploaded", "build-102"], finishTime: "2026-12-21T11:50:00Z" };
    let ready: unknown[] = [];
    const routes = {
      "tagFilters=uploaded": () => json({ value: [uploaded] }),
      "tagFilters=testflight-ready": () => json({ value: ready }),
      "statusFilter=notStarted,inProgress": () => json({ value: [] }),
      "pipelines/4/runs": () => json({ id: 30 }),
      "build/builds/30?": () => json({ id: 30, tags: [] }),
    };
    const { ios, calls } = release(routes);
    expect(await ios.pollPending(now, () => true)).toBe(102);
    expect(JSON.parse(String(calls.find((call) => call.url.includes("pipelines/4/runs"))!.init?.body)).templateParameters).toEqual({ mode: "poll", build: "102" });
    expect(await ios.pollPending(now + 60_000, () => true)).toBeUndefined();
    for (let i = 1; i < 8; i++) expect(await ios.pollPending(now + i * 9 * 60_000, () => true)).toBe(102);
    const messages: string[] = [];
    expect(await ios.pollPending(now + 9 * 9 * 60_000, (message) => (messages.push(message), true))).toBeUndefined();
    expect(messages).toHaveLength(1);
    ready = [{ id: 31, tags: ["testflight-ready", "build-102"] }];
    expect(await ios.pollPending(now + 20 * 9 * 60_000, () => true)).toBeUndefined();
  });

  describe("rescue", () => {
    const failed = { id: 5, run_number: 61, head_sha: SHA, status: "completed", conclusion: "failure", html_url: "u", created_at: "2026-12-23T10:00:00Z" };
    const github = (archive: string) => ({
      "status=in_progress": () => json({ workflow_runs: [] }),
      "status=queued": () => json({ workflow_runs: [] }),
      "runs/5/jobs": () => json({ jobs: [{ name: "simulator", status: "completed", conclusion: "cancelled" }, { name: "archive", status: "completed", conclusion: archive }] }),
      "workflows/ios.yml/runs": () => json({ workflow_runs: [failed] }),
    });
    const azureQueue = { ...azureIdle, "pipelines/3/runs": () => json({ id: 9 }), "build/builds/9?": () => json({ id: 9, status: "notStarted", tags: [] }) };

    it("hands a change GitHub could not archive to Azure once, and says so", async () => {
      const notes: string[] = [];
      const { ios } = release({ ...head, ...github("failure"), ...azureQueue });
      expect(await ios.rescue(Date.now(), (message) => !!notes.push(message))).toBe("azure");
      expect(await ios.rescue(Date.now(), (message) => !!notes.push(message))).toBeUndefined();
      expect(notes).toHaveLength(1);
      expect(notes[0]).toContain("Azure Pipelines");
      expect(ios.attempts().map((attempt) => [attempt.provider, attempt.sha])).toEqual([["github", SHA.slice(0, 7)], ["azure", SHA.slice(0, 7)]]);
    });

    it("does not ask again when the first request was refused, and ignores failed tests", async () => {
      const notes: string[] = [];
      const busy = release({ ...head, ...github("failure"), "pipelines/3/runs": () => json({}, 500), "statusFilter=notStarted,inProgress": () => json({ value: [{ id: 9, sourceVersion: "c".repeat(40), tags: [] }] }) });
      await busy.ios.rescue(Date.now(), (message) => !!notes.push(message));
      await busy.ios.rescue(Date.now(), (message) => !!notes.push(message));
      expect(notes).toHaveLength(1);
      expect(busy.ios.attempts()).toHaveLength(2);
      const broken = release({ ...head, ...github("failure"), "runs/5/jobs": () => json({ jobs: [{ name: "simulator", status: "completed", conclusion: "failure" }] }), ...azureQueue });
      expect(await broken.ios.rescue(Date.now(), () => true)).toBeUndefined();
    });

    it("leaves a change whose archive was built to the TestFlight sender", async () => {
      const { ios } = release({ ...head, ...github("success"), ...azureQueue });
      expect(await ios.rescue(Date.now(), () => true)).toBeUndefined();
      expect(ios.attempts()).toEqual([]);
    });

    it("says when there is no other provider to try", async () => {
      const notes: string[] = [];
      const { ios } = release({ ...head, ...github("failure") }, false);
      expect(await ios.rescue(Date.now(), (message) => !!notes.push(message))).toBeUndefined();
      expect(notes[0]).toContain("Azure no está conectado");
    });
  });
});

