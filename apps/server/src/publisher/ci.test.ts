import { describe, expect, it } from "vitest";
import { GithubActions, githubRepo } from "./ci.js";

const SHA = "a".repeat(40);
const RUN_URL = "https://github.com/owner/jarvis/actions/runs/9";

function fakeGitHub(pages: Record<string, unknown[]>) {
  const requested: string[] = [];
  const fetchFn = (async (input: string | URL | Request) => {
    const url = String(input);
    requested.push(url);
    const key = Object.keys(pages).find((path) => url.includes(path));
    const answers = key ? pages[key] : undefined;
    const body = answers && answers.length > 1 ? answers.shift() : answers?.[0];
    if (body === undefined || body === 403) return new Response("rate limited", { status: 403 });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  let clock = 0;
  const actions = new GithubActions(
    "owner/jarvis",
    fetchFn,
    async (ms) => {
      clock += ms;
    },
    () => clock,
  );
  return { actions, requested };
}

const run = (status: string, conclusion: string | null) => ({ workflow_runs: [{ id: 9, status, conclusion, html_url: RUN_URL }] });

describe("GitHub Actions checks", () => {
  it("waits for the commit's ci run until it passes", async () => {
    const { actions, requested } = fakeGitHub({ "/workflows/ci.yml/runs": [{ workflow_runs: [] }, run("in_progress", null), run("completed", "success")] });
    await expect(actions.wait(SHA, 10 * 60_000)).resolves.toEqual({ status: "passed" });
    expect(requested).toHaveLength(3);
    expect(requested[0]).toBe(`https://api.github.com/repos/owner/jarvis/actions/workflows/ci.yml/runs?head_sha=${SHA}&event=push&per_page=5`);
  });

  it("answers the failed steps and the error annotations with file and line", async () => {
    const { actions } = fakeGitHub({
      "/workflows/ci.yml/runs": [run("completed", "failure")],
      "/runs/9/jobs": [
        {
          jobs: [
            { id: 31, name: "check", conclusion: "failure", steps: [{ name: "Run pnpm lint", conclusion: "success" }, { name: "Run pnpm test", conclusion: "failure" }] },
            { id: 32, name: "docker", conclusion: "success", steps: [] },
          ],
        },
      ],
      "/check-runs/31/annotations": [
        [
          { path: "apps/web/src/a.test.ts", start_line: 12, annotation_level: "failure", message: "AssertionError: expected 'b' to be 'a'\n- Expected\n+ Received" },
          { path: ".github", start_line: null, annotation_level: "failure", message: "Process completed with exit code 1." },
          { path: "apps/web/src/b.ts", start_line: 3, annotation_level: "warning", message: "unused" },
        ],
      ],
    });
    const outcome = await actions.wait(SHA, 60_000);
    expect(outcome).toEqual({ status: "failed", details: `${RUN_URL}\ncheck › Run pnpm test\napps/web/src/a.test.ts:12 AssertionError: expected 'b' to be 'a' - Expected` });
  });

  it("keeps waiting through rejected calls and stops at the deadline", async () => {
    const { actions, requested } = fakeGitHub({ "/workflows/ci.yml/runs": [403] });
    await expect(actions.wait(SHA, 2 * 60_000)).resolves.toEqual({ status: "timeout" });
    expect(requested.length).toBeGreaterThanOrEqual(4);
  });

  it("reads the repository from its clone URL", () => {
    expect(githubRepo("https://github.com/owner/jarvis-personal-assistant.git")).toBe("owner/jarvis-personal-assistant");
    expect(githubRepo("git@github.com:owner/jarvis.git")).toBe("owner/jarvis");
    expect(() => githubRepo("https://example.invalid/jarvis.git")).toThrow();
  });
});
