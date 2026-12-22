import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CiOutcome } from "./ci.js";
import { forbiddenPaths, patchPaths, Publisher, type Exec, type ExecResult } from "./publisher.js";
import { PublicationSpool, type PublishResult } from "./spool.js";

const KEY = "s".repeat(64);
const PATCH = "diff --git a/apps/web/src/a.ts b/apps/web/src/a.ts\n--- a/apps/web/src/a.ts\n+++ b/apps/web/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n";
const ID = "6f1c2b9e-1d2a-4c3b-8e4f-5a6b7c8d9e0f";
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Call {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

function setup(answers: (call: Call) => Partial<ExecResult> | undefined = () => undefined, outcome: CiOutcome = { status: "passed" }) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-publish-"));
  dirs.push(dir);
  mkdirSync(join(dir, "requests"), { recursive: true });
  mkdirSync(join(dir, "results"), { recursive: true });
  const calls: Call[] = [];
  const exec: Exec = async (command, args, options) => {
    const call = { command, args, ...(options.env ? { env: options.env } : {}) };
    calls.push(call);
    const defaults: ExecResult =
      (args[0] === "diff" && args.includes("--cached")) || args.includes("--reverse") ? { code: 1, output: "" } : args[0] === "rev-parse" ? { code: 0, output: "abc123def456\n" } : { code: 0, output: "" };
    return { ...defaults, ...answers(call) };
  };
  const publisher = new Publisher(
    {
      dir,
      signingKey: KEY,
      fetchUrl: "https://example.invalid/jarvis.git",
      pushUrl: "git@example.invalid:owner/jarvis.git",
      sshKey: "/keys/publish",
      knownHosts: "/keys/known_hosts",
      authorName: "Owner",
      authorEmail: "owner@example.invalid",
      jarvisDir: "/opt/jarvis",
      checkTimeoutMs: 1000,
      deployTimeoutMs: 1000,
    },
    exec,
    {
      wait: async (commit) => {
        calls.push({ command: "ci", args: [commit] });
        return outcome;
      },
    },
    { info: () => {}, warn: () => {} },
    () => new Date("2026-11-22T12:00:00Z"),
  );
  const submit = (patch = PATCH, key = KEY) =>
    new PublicationSpool(dir, key).submit({ id: ID, taskRef: 7, commitTitle: "feat(web): add a greeting", requestedAt: "2026-11-22T11:59:00.000Z" }, patch);
  const result = () => JSON.parse(readFileSync(join(dir, "results", `${ID}.json`), "utf8")) as PublishResult;
  const ran = (command: string, first?: string) => calls.filter((call) => call.command === command && (!first || call.args[0] === first || call.args.includes(first)));
  const pushed = () => ran("git", "push").map((call) => call.args.at(-1));
  return { dir, calls, publisher, submit, result, ran, pushed };
}

describe("patch paths", () => {
  it("reads every path a patch touches and blocks the privileged ones", () => {
    const patch = `${PATCH}diff --git a/infra/scripts/deploy.sh b/infra/scripts/deploy.sh\ndiff --git a/apps/server/src/publisher/spool.ts b/apps/server/src/publisher/spool.ts\ndiff --git a/apps/server/src/ops/server-ops.ts b/apps/server/src/ops/server-ops.ts\ndiff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml\ndiff --git a/Dockerfile b/Dockerfile\n`;
    expect(forbiddenPaths(patchPaths(patch))).toEqual(["infra/scripts/deploy.sh", "apps/server/src/publisher/spool.ts", "apps/server/src/ops/server-ops.ts", ".github/workflows/ci.yml"]);
    expect(forbiddenPaths(["apps/web/../../etc/passwd"])).toHaveLength(1);
    expect(forbiddenPaths(patchPaths(PATCH))).toEqual([]);
  });
});

describe("publisher", () => {
  it("leaves Construir's server operations to the operations runner, between publications", async () => {
    const { dir, publisher } = setup();
    writeFileSync(join(dir, "requests", "ops-6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a11.json"), "{}");
    let between = 0;
    await publisher.runPending(async () => {
      between += 1;
    });
    expect(between).toBe(1);
    expect(existsSync(join(dir, "requests", "ops-6c1b8f0e-8a4d-4f6e-9a55-1c3f1d8b2a11.json"))).toBe(true);
  });

  it("commits as the owner, has GitHub check it on a publish branch, then moves main and deploys that commit", async () => {
    const { dir, publisher, submit, result, calls, ran, pushed } = setup();
    submit();
    await publisher.runPending();

    expect(result()).toMatchObject({ status: "published", step: "deploy", commit: "abc123def456" });
    const order = calls.map((call) => `${call.command} ${call.args.filter((arg) => !arg.startsWith("-c") && !arg.includes("=")).slice(0, 1).join(" ")} ${call.args.at(-1)}`);
    const at = (prefix: string) => order.findIndex((line) => line.startsWith(prefix));
    expect(at("git commit")).toBeLessThan(at("git push +HEAD:refs/heads/publish/6f1c2b9e"));
    expect(at("git push +HEAD:refs/heads/publish/6f1c2b9e")).toBeLessThan(at("ci "));
    expect(at("ci ")).toBeLessThan(at("git push HEAD:refs/heads/main"));
    expect(at("git push HEAD:refs/heads/main")).toBeLessThan(at("infra/scripts/deploy.sh"));
    expect(ran("ci")[0]?.args).toEqual(["abc123def456"]);
    expect(pushed()).toEqual(["+HEAD:refs/heads/publish/6f1c2b9e", ":refs/heads/publish/6f1c2b9e", "HEAD:refs/heads/main"]);
    expect(ran("docker")).toEqual([]);
    expect(ran("infra/scripts/deploy.sh")[0]?.args).toEqual(["abc123def456"]);
    expect(ran("git", "commit")[0]?.args).toEqual(expect.arrayContaining(["user.name=Owner", "user.email=owner@example.invalid", "feat(web): add a greeting"]));
    expect(ran("git", "push").every((call) => call.env?.GIT_SSH_COMMAND?.includes("-i /keys/publish"))).toBe(true);
    expect(existsSync(join(dir, "done", `${ID}.json`))).toBe(true);
    expect(existsSync(join(dir, "requests", `${ID}.json`))).toBe(false);
  });

  it("publishes again on top of main when someone else's commit landed during the checks", async () => {
    let refused = 0;
    const { publisher, submit, result, ran, pushed } = setup((call) => {
      if (call.args[0] === "push" && call.args.at(-1) === "HEAD:refs/heads/main" && refused++ === 0) return { code: 1 };
      if (call.args[0] === "merge-base" && call.args[2] === "origin/main") return { code: 1 };
      return undefined;
    });
    submit();
    await publisher.runPending();
    expect(result()).toMatchObject({ status: "published", step: "deploy" });
    expect(pushed().filter((ref) => ref === "HEAD:refs/heads/main")).toHaveLength(2);
    expect(ran("ci")).toHaveLength(2);
    expect(ran("git", "commit")).toHaveLength(2);
  });

  it("fails at the push when GitHub refuses it and main did not move, and after two new starts", async () => {
    const stuck = setup((call) => (call.args[0] === "push" && call.args.at(-1) === "HEAD:refs/heads/main" ? { code: 1 } : undefined));
    stuck.submit();
    await stuck.publisher.runPending();
    expect(stuck.result()).toMatchObject({ status: "failed", step: "push" });
    expect(stuck.ran("ci")).toHaveLength(1);
    expect(stuck.ran("infra/scripts/deploy.sh")).toEqual([]);

    const busy = setup((call) => ((call.args[0] === "merge-base" && call.args[2] === "origin/main") || (call.args[0] === "push" && call.args.at(-1) === "HEAD:refs/heads/main") ? { code: 1 } : undefined));
    busy.submit();
    await busy.publisher.runPending();
    expect(busy.result()).toMatchObject({ status: "failed", step: "push" });
    expect(busy.ran("ci")).toHaveLength(3);
  });

  it("refuses a request that was not signed by the server", async () => {
    const { publisher, submit, result, calls } = setup();
    submit(PATCH, "f".repeat(64));
    await publisher.runPending();
    expect(result()).toMatchObject({ status: "failed", step: "verify" });
    expect(calls).toEqual([]);
  });

  it("refuses a patch that was swapped after the tap", async () => {
    const { dir, publisher, submit, result, calls } = setup();
    submit();
    writeFileSync(join(dir, "requests", `${ID}.patch`), PATCH.replace("+b", "+evil"));
    await publisher.runPending();
    expect(result()).toMatchObject({ status: "failed", step: "verify", message: expect.stringContaining("no coincide") });
    expect(calls).toEqual([]);
  });

  it("refuses changes to the deploy pipeline", async () => {
    const { publisher, submit, result, calls } = setup();
    submit("diff --git a/infra/scripts/deploy.sh b/infra/scripts/deploy.sh\n--- a/x\n+++ b/x\n");
    await publisher.runPending();
    expect(result()).toMatchObject({ status: "failed", step: "verify", message: expect.stringContaining("infra/scripts/deploy.sh") });
    expect(calls).toEqual([]);
  });

  it("reports a change that is already in JARVIS as published, without checking or deploying again", async () => {
    const { publisher, submit, result, ran } = setup((call) => (call.args.includes("--reverse") ? { code: 0, output: "" } : undefined));
    submit();
    await publisher.runPending();
    expect(result()).toMatchObject({ status: "published", step: "apply", commit: "abc123def456", message: "El cambio ya estaba publicado en JARVIS." });
    expect(ran("ci")).toEqual([]);
    expect(ran("git", "push")).toEqual([]);
    expect(ran("infra/scripts/deploy.sh")).toEqual([]);
  });

  it("leaves main alone and removes the publish branch when GitHub's checks fail", async () => {
    const details = "https://github.com/owner/jarvis/actions/runs/1\ncheck › Run pnpm test\napps/web/src/a.test.ts:12 AssertionError: expected 'b' to be 'a'";
    const { publisher, submit, result, ran, pushed } = setup(undefined, { status: "failed", details });
    submit();
    await publisher.runPending();
    expect(result()).toMatchObject({ status: "failed", step: "checks", message: expect.stringContaining("apps/web/src/a.test.ts:12 AssertionError") });
    expect(pushed()).toEqual(["+HEAD:refs/heads/publish/6f1c2b9e", ":refs/heads/publish/6f1c2b9e"]);
    expect(ran("infra/scripts/deploy.sh")).toEqual([]);
  });

  it("gives up without touching main when GitHub does not finish in time", async () => {
    const { publisher, submit, result, ran, pushed } = setup(undefined, { status: "timeout" });
    submit();
    await publisher.runPending();
    expect(result()).toMatchObject({ status: "failed", step: "checks", message: expect.stringContaining("GitHub no terminó") });
    expect(pushed()).not.toContain("HEAD:refs/heads/main");
    expect(ran("infra/scripts/deploy.sh")).toEqual([]);
  });

  it("rolls back and reverts on GitHub when the deploy fails", async () => {
    const { publisher, submit, result, ran, pushed } = setup((call) => (call.command === "infra/scripts/deploy.sh" && call.args[0] !== "rollback" ? { code: 1, output: "container unhealthy" } : undefined));
    submit();
    await publisher.runPending();
    expect(result()).toMatchObject({ status: "failed", step: "deploy", message: expect.stringContaining("revertí el commit") });
    expect(ran("infra/scripts/deploy.sh").map((call) => call.args[0])).toEqual(["abc123def456", "rollback"]);
    expect(ran("git", "revert")).toHaveLength(1);
    expect(pushed().filter((ref) => ref === "HEAD:refs/heads/main")).toHaveLength(2);
  });

  it("publishes nothing while the server copy has changes that are not on GitHub", async () => {
    const { publisher, submit, result, ran } = setup((call) => (call.args[0] === "merge-base" ? { code: 1 } : undefined));
    submit();
    await publisher.runPending();
    expect(result()).toMatchObject({ status: "failed", step: "prepare" });
    expect(ran("git", "apply")).toEqual([]);
  });

  it("does not publish twice a request that already finished", async () => {
    const { dir, publisher, submit, calls } = setup();
    submit();
    writeFileSync(join(dir, "results", `${ID}.json`), JSON.stringify({ id: ID, status: "published", at: "2026-11-22T12:00:00.000Z" }));
    await publisher.runPending();
    expect(calls).toEqual([]);
    expect(existsSync(join(dir, "done", `${ID}.json`))).toBe(true);
  });
});
