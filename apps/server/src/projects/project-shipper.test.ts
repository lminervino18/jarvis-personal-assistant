import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GitHubError, type GitHubClient } from "../integrations/github/github-client.js";
import type { ServiceAccountStore } from "../integrations/service-accounts.js";
import type { DeployFile, DeployOptions, VercelClient } from "../integrations/vercel/vercel-client.js";
import type { Task } from "../tasks/task-store.js";
import { ProviderError } from "../integrations/provider-api.js";
import { ResourceError } from "./product-resources.js";
import { ProjectShipper, ShipError, shipKind, type ProjectShipperDeps } from "./project-shipper.js";
import { parseRepo, projectSlug } from "./repo-projects.js";

const run = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "seed", GIT_AUTHOR_EMAIL: "seed@example.test", GIT_COMMITTER_NAME: "seed", GIT_COMMITTER_EMAIL: "seed@example.test" },
  });

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "shipper-test-"));
  dirs.push(dir);
  return dir;
}

/** A bare "GitHub" repository with one commit on main, and the reviewed patch the agents made on top of it. */
function setup() {
  const root = scratch();
  const origin = join(root, "origin.git");
  run(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  const seed = join(root, "seed");
  run(root, "clone", "--quiet", origin, seed);
  writeFileSync(join(seed, "README.md"), "# app\n");
  run(seed, "add", "-A");
  run(seed, "commit", "--quiet", "-m", "init");
  run(seed, "push", "--quiet", "origin", "HEAD:main");
  writeFileSync(join(seed, "README.md"), "# app\n\nNueva sección.\n");
  writeFileSync(join(seed, "feature.ts"), "export const answer = 42;\n");
  run(seed, "add", "-A");
  const patch = run(seed, "diff", "--binary", "--cached");
  return { root, origin, patch };
}

function task(target: Task["target"]): Task {
  return {
    id: "8f3c2f4e-0000-4000-8000-000000000001",
    ref: 7,
    title: "Agregar la feature",
    request: "Agregá la feature",
    source: "manual",
    kind: "deliverable",
    status: "ready",
    phase: null,
    paused: false,
    iteration: 1,
    fixRounds: 0,
    attempts: 0,
    pendingFeedback: [],
    ownerNotes: [],
    costUsd: 0.1,
    budgetUsd: 5,
    createdAt: "2026-11-25T12:00:00.000Z",
    updatedAt: "2026-11-25T12:00:00.000Z",
    evidence: { diffPath: "diff.patch", changedFiles: ["README.md", "feature.ts"], diffStat: "2 files" } as Task["evidence"],
    report: { summary: "Agregué la feature con tests." } as Task["report"],
    target,
  };
}

function shipper(
  patch: string | (() => string),
  remote: (repo: string) => string,
  options: {
    vercel?: boolean;
    deployed?: DeployFile[];
    deploys?: DeployOptions[];
    projects?: ProjectShipperDeps["projects"];
    resources?: ProjectShipperDeps["resources"];
    protected?: boolean;
    mergeFails?: boolean;
    openPull?: number;
    silent?: boolean;
    created?: string[];
  } = {},
) {
  const merged: number[] = [];
  const pulls: { repo: string; input: { head: string } }[] = [];
  const github = {
    profile: async () => ({ login: "owner", id: 7 }),
    requiresPullRequest: async () => options.protected ?? false,
    createPull: async (_token: string, repo: string, input: { head: string }) => {
      if (pulls.some((pull) => pull.repo === repo && pull.input.head === input.head)) throw new GitHubError("conflict", 422);
      pulls.push({ repo, input });
      return { url: `https://github.com/${repo}/pull/${pulls.length}`, number: pulls.length };
    },
    openPull: async () => options.openPull,
    mergePull: async (_token: string, _repo: string, number: number) => {
      if (options.mergeFails) throw new GitHubError("rejected", 405);
      merged.push(number);
    },
    createRepo: async (_token: string, input: { name: string }, organization?: string) => {
      if (options.created?.includes(input.name)) throw new GitHubError("rejected", 422);
      options.created?.push(input.name);
      return { full_name: `${organization ?? "owner"}/${input.name}`, html_url: `https://github.com/${organization ?? "owner"}/${input.name}` };
    },
    repo: async (_token: string, fullName: string) => {
      if (!options.created?.includes(fullName.split("/")[1] ?? "")) throw new GitHubError("not_found", 404);
      return { full_name: fullName, html_url: `https://github.com/${fullName}` };
    },
  } as unknown as GitHubClient;
  const vercel = {
    deploy: async (_token: string, _team: string | undefined, name: string, files: DeployFile[], deploy: DeployOptions) => {
      options.deployed?.push(...files);
      options.deploys?.push(deploy);
      return { id: `dpl_${options.deploys?.length ?? 1}`, url: `https://${deploy.host ?? `${name}-review.vercel.test`}` };
    },
    answers: async () => !options.silent,
  } as unknown as VercelClient;
  const accounts = {
    token: (provider: string) => (provider === "github" ? "token" : options.vercel ? "vercel-token" : undefined),
    get: () => ({ detail: "team_1" }),
  } as unknown as ServiceAccountStore;
  const layout = { patch: () => (typeof patch === "string" ? patch : patch()) };
  return { pulls, merged, shipper: new ProjectShipper({ github, vercel, accounts, layout, projectsDomain: "example.test", remote, ...(options.projects ? { projects: options.projects } : {}), ...(options.resources ? { resources: options.resources } : {}) }) };
}

describe("taking a new project down", () => {
  function retiring(options: { connected?: boolean; release?: () => Promise<void> } = {}) {
    const calls: string[] = [];
    const github = { archiveRepo: async (_token: string, repo: string) => void calls.push(`archive ${repo}`) } as unknown as GitHubClient;
    const vercel = { deleteProject: async (_token: string, team: string | undefined, name: string) => void calls.push(`delete ${name} of ${team}`) } as unknown as VercelClient;
    const accounts = { token: () => (options.connected === false ? undefined : "token"), get: () => ({ detail: "team_1" }) } as unknown as ServiceAccountStore;
    const resources = { provision: async () => undefined, release: options.release ?? (async (name: string) => void calls.push(`release ${name}`)) };
    return { calls, shipper: new ProjectShipper({ github, vercel, accounts, layout: { patch: () => "" }, resources }) };
  }

  it("deletes the site, then what it holds in the studio's accounts, and archives its repository", async () => {
    const { shipper: ship, calls } = retiring();
    await ship.retire("estudio-sur", "owner/estudio-sur");
    expect(calls).toEqual(["delete estudio-sur of team_1", "release estudio-sur", "archive owner/estudio-sur"]);
    calls.length = 0;
    await ship.retire("sin-repo", undefined);
    expect(calls).toEqual(["delete sin-repo of team_1", "release sin-repo"]);
  });

  it("says what is left when a part could not be taken down, and leaves the repository as it was", async () => {
    const left = retiring({ release: () => Promise.reject(new ResourceError("El bucket todavía tiene archivos por borrar.")) });
    await expect(left.shipper.retire("estudio-sur", "owner/estudio-sur")).rejects.toThrow(/todavía tiene archivos/);
    expect(left.calls).toEqual(["delete estudio-sur of team_1"]);
    const down = retiring({ release: () => Promise.reject(new ProviderError("neon", "unavailable")) });
    await expect(down.shipper.retire("estudio-sur", "owner/estudio-sur")).rejects.toThrow(/neon no pudo dar de baja/);
    await expect(retiring({ connected: false }).shipper.retire("estudio-sur", undefined)).rejects.toThrow(ShipError);
  });
});

/** What the agents leave in a new project: every file is new, against an empty baseline. */
function freshPatch(root: string, extra: Record<string, string> = {}): string {
  const work = join(root, "new-work");
  run(root, "init", "--quiet", "--initial-branch=main", work);
  for (const [file, text] of Object.entries(extra)) writeFileSync(join(work, file), text);
  writeFileSync(join(work, "index.html"), "<h1>mi-app</h1>\n");
  writeFileSync(join(work, "app.js"), "console.log('hola');\n");
  run(work, "add", "-A");
  return run(work, "diff", "--binary", "--cached");
}

const authorOf = (origin: string, ref: string) => run(origin, "log", "-1", "--format=%an <%ae>|%s|%b", ref).trim();

describe("ProjectShipper", () => {
  it("pushes the reviewed patch to a task branch as the owner and opens a pull request", async () => {
    const { origin, patch } = setup();
    const { shipper: ship, pulls } = shipper(patch, () => origin);
    const steps: string[] = [];
    const result = await ship.ship(task({ kind: "github", repo: "owner/app", base: "main" }), "pr", "feat: add the feature", (step) => steps.push(step));

    expect(result.url).toBe("https://github.com/owner/app/pull/1");
    expect(authorOf(origin, "jarvis/tarea-7")).toBe("owner <7+owner@users.noreply.github.com>|feat: add the feature|");
    expect(run(origin, "show", "jarvis/tarea-7:feature.ts")).toContain("answer = 42");
    expect(run(origin, "log", "-1", "--format=%s", "main").trim()).toBe("init");
    expect(pulls).toEqual([{ repo: "owner/app", input: expect.objectContaining({ head: "jarvis/tarea-7", base: "main", title: "feat: add the feature" }) }]);
    expect(steps).toEqual(["clone", "apply", "push", "pull_request"]);
  });

  it("pushes straight onto the base branch when asked and GitHub does not protect it", async () => {
    const { origin, patch } = setup();
    const result = await shipper(patch, () => origin).shipper.ship(task({ kind: "github", repo: "owner/app", base: "main" }), "main", "feat: add the feature", () => {});
    expect(result.kind).toBe("main");
    expect(result.url).toMatch(/^https:\/\/github\.com\/owner\/app\/commit\/[0-9a-f]{40}$/);
    expect(authorOf(origin, "main")).toBe("owner <7+owner@users.noreply.github.com>|feat: add the feature|");
  });

  it("opens a pull request instead when GitHub protects the base branch or requires pull requests", async () => {
    const { origin, patch } = setup();
    const { shipper: ship, pulls, merged } = shipper(patch, () => origin, { protected: true });
    const result = await ship.ship(task({ kind: "github", repo: "owner/app", base: "main" }), "main", "feat: add the feature", () => {});
    expect(result).toMatchObject({ kind: "pr", url: "https://github.com/owner/app/pull/1", message: expect.stringContaining("protegida") });
    expect(result.message).toContain("Lo mergeé a main");
    expect(merged).toEqual([1]);
    expect(run(origin, "log", "-1", "--format=%s", "main").trim()).toBe("init");
    expect(pulls).toEqual([{ repo: "owner/app", input: expect.objectContaining({ head: "jarvis/tarea-7", base: "main" }) }]);
  });

  it("leaves the pull request open and says so when GitHub refuses to merge it, and never merges one that was not meant for the base", async () => {
    const { origin, patch } = setup();
    const refused = await shipper(patch, () => origin, { protected: true, mergeFails: true }).shipper.ship(
      task({ kind: "github", repo: "owner/app", base: "main" }),
      "main",
      "feat: add the feature",
      () => {},
    );
    expect(refused.message).toContain("No pude mergearlo");
    const plain = shipper(patch, () => origin, { protected: true });
    await plain.shipper.ship(task({ kind: "github", repo: "owner/app", base: "main" }), "pr", "feat: add the feature", () => {});
    expect(plain.merged).toEqual([]);
  });

  it("merges the pull request that was already open, or says it could not find it", async () => {
    const { origin, patch } = setup();
    const target = task({ kind: "github", repo: "owner/app", base: "main", branch: "jarvis/construir-abc" });
    const found = shipper(patch, () => origin, { protected: true, openPull: 5 });
    await found.shipper.ship(target, "pr", "feat: add the feature", () => {});
    const again = await found.shipper.ship(target, "main", "feat: add the feature", () => {});
    expect(again.message).toContain("el PR ya estaba abierto");
    expect(found.merged).toEqual([5]);
    const lost = shipper(patch, () => origin, { protected: true });
    await lost.shipper.ship(target, "pr", "feat: add the feature", () => {});
    expect((await lost.shipper.ship(target, "main", "feat: add the feature", () => {})).message).toContain("No pude ubicar el PR");
  });

  it("falls back to a pull request merged on its own when GitHub rejects the direct push", async () => {
    const { origin, patch } = setup();
    writeFileSync(join(origin, "hooks", "pre-receive"), "#!/bin/sh\nwhile read old new ref; do [ \"$ref\" = refs/heads/main ] && exit 1; done\nexit 0\n", { mode: 0o755 });
    const { shipper: ship, merged } = shipper(patch, () => origin);
    const result = await ship.ship(task({ kind: "github", repo: "owner/app", base: "main" }), "main", "feat: add the feature", () => {});
    expect(result.kind).toBe("pr");
    expect(merged).toEqual([1]);
  });

  it("creates a new repository, pushes main and deploys its files to the project's subdomain", async () => {
    const { root } = setup();
    const patch = freshPatch(root);
    const fresh = join(root, "fresh.git");
    mkdirSync(fresh);
    run(fresh, "init", "--quiet", "--bare", "--initial-branch=main");
    const deployed: DeployFile[] = [];
    const result = await shipper(patch, () => fresh, { vercel: true, deployed }).shipper.ship(task({ kind: "new", name: "mi-app" }), "new", "feat: create mi-app", () => {});

    expect(result.url).toBe("https://mi-app.example.test");
    expect(run(fresh, "ls-tree", "--name-only", "main").split("\n").filter(Boolean).sort()).toEqual(["app.js", "index.html"]);
    expect(authorOf(fresh, "main")).toBe("owner <7+owner@users.noreply.github.com>|feat: create mi-app|");
    expect(deployed.map((file) => file.file).sort()).toEqual(["app.js", "index.html"]);
  });

  it("creates the repository in the organization the target names, and finds it there on a retry", async () => {
    const { root } = setup();
    const patch = freshPatch(root);
    const fresh = join(root, "fresh.git");
    mkdirSync(fresh);
    run(fresh, "init", "--quiet", "--bare", "--initial-branch=main");
    const created: string[] = [];
    const { shipper: ship } = shipper(patch, () => fresh, { vercel: true, created });
    const product = task({ kind: "new", name: "estudio-sur", owner: "estudio-org" });
    expect((await ship.ship(product, "new", "feat: create estudio-sur", () => {})).repo).toBe("estudio-org/estudio-sur");
    expect((await ship.ship(product, "new", "feat: create estudio-sur", () => {}, undefined, false, { resume: true })).repo).toBe("estudio-org/estudio-sur");
    expect(created).toEqual(["estudio-sur"]);
  });

  it("gives a product the studio ordered what its ovante.json asks for before deploying, and nobody else", async () => {
    const { root } = setup();
    const patch = freshPatch(root, { "ovante.json": JSON.stringify({ resources: ["database", "files"] }), "package.json": JSON.stringify({ dependencies: { next: "16.4.5" } }) });
    const fresh = join(root, "fresh.git");
    mkdirSync(fresh);
    run(fresh, "init", "--quiet", "--bare", "--initial-branch=main");
    const order: string[] = [];
    const deploys: DeployOptions[] = [];
    const created: string[] = [];
    const resources = { provision: async (name: string, needs: object, framework?: string) => void order.push(`${name} ${JSON.stringify(needs)} ${framework} before deploy ${deploys.length + 1}`), release: async () => undefined };
    const { shipper: ship } = shipper(patch, () => fresh, { vercel: true, deploys, created, resources });
    await ship.ship({ ...task({ kind: "new", name: "estudio-sur" }), source: "ovante" }, "new", "feat: create estudio-sur", () => {}, undefined, false, { stage: "preview" });
    expect(order).toEqual(['estudio-sur {"database":true,"files":true,"mail":false,"google":false} nextjs before deploy 1']);
    await ship.ship(task({ kind: "new", name: "estudio-sur" }), "new", "feat: create estudio-sur", () => {}, undefined, false, { resume: true });
    expect(order).toHaveLength(1);
    const bare = shipper(patch, () => fresh, { vercel: true, created });
    await expect(bare.shipper.ship({ ...task({ kind: "new", name: "estudio-sur" }), source: "ovante" }, "new", "feat: create estudio-sur", () => {}, undefined, false, { resume: true })).rejects.toThrow(/recursos propios/);
  });

  it("leaves a review version first, then publishes the approved one on its host without creating the repository again", async () => {
    const { root } = setup();
    const fresh = join(root, "fresh.git");
    mkdirSync(fresh);
    run(fresh, "init", "--quiet", "--bare", "--initial-branch=main");
    const deploys: DeployOptions[] = [];
    const created: string[] = [];
    const { shipper: ship } = shipper(freshPatch(root), () => fresh, { vercel: true, deploys, created });
    const product = task({ kind: "new", name: "landing-sol", domain: "sol.example.test" });

    const review = await ship.ship(product, "new", "feat: create the landing", () => {}, undefined, false, { stage: "preview" });
    expect(review).toMatchObject({ url: "https://landing-sol-review.vercel.test", repo: "owner/landing-sol", deployment: "dpl_1" });
    const steps: string[] = [];
    const live = await ship.ship(product, "new", "feat: create the landing", (step) => steps.push(step), undefined, false, { stage: "production", resume: true });

    expect(live).toMatchObject({ url: "https://sol.example.test", commit: review.commit });
    expect(deploys).toEqual([{ production: false }, { production: true, host: "sol.example.test" }]);
    expect(created).toEqual(["landing-sol"]);
    expect(run(fresh, "rev-list", "--count", "main").trim()).toBe("1");
    expect(steps).toEqual(["repository", "apply", "deploy", "domain"]);
  });

  it("puts a later change on top of what the repository has, and says so when the host does not answer", async () => {
    const { root } = setup();
    const fresh = join(root, "fresh.git");
    mkdirSync(fresh);
    run(fresh, "init", "--quiet", "--bare", "--initial-branch=main");
    const created: string[] = [];
    let patch = freshPatch(root);
    const { shipper: ship } = shipper(() => patch, () => fresh, { vercel: true, created, silent: true });
    const product = task({ kind: "new", name: "landing-sol", domain: "sol.example.test" });
    await ship.ship(product, "new", "feat: create the landing", () => {}, undefined, false, { stage: "preview" });

    writeFileSync(join(root, "new-work", "horarios.html"), "<p>De 7 a 20</p>\n");
    run(join(root, "new-work"), "add", "-A");
    patch = run(join(root, "new-work"), "diff", "--binary", "--cached");
    await ship.ship(product, "new", "feat: add the opening hours", () => {}, undefined, false, { stage: "preview", resume: true });

    expect(run(fresh, "log", "--format=%s", "main").trim().split("\n")).toEqual(["feat: add the opening hours", "feat: create the landing"]);
    expect(run(fresh, "ls-tree", "--name-only", "main")).toContain("horarios.html");
    await expect(ship.ship(product, "new", "feat: add the opening hours", () => {}, undefined, false, { stage: "production", resume: true })).rejects.toMatchObject({ step: "domain" });
  });

  it("opens the pull request from the branch the target names, and updates the agents' copy whether or not it shipped", async () => {
    const { origin, patch } = setup();
    const prepare = vi.fn(async () => ({ project: "gh-owner-app", target: { kind: "github" as const, repo: "owner/app", base: "main" } }));
    const { shipper: ship, pulls } = shipper(patch, () => origin, { projects: { prepare } });
    await ship.ship(task({ kind: "github", repo: "owner/app", base: "main", branch: "jarvis/construir-abc" }), "pr", "feat: add the feature", () => {});
    expect(run(origin, "show", "jarvis/construir-abc:feature.ts")).toContain("answer = 42");
    expect(pulls).toEqual([{ repo: "owner/app", input: expect.objectContaining({ head: "jarvis/construir-abc" }) }]);
    expect(prepare).toHaveBeenCalledWith("owner/app");

    await expect(ship.ship(task({ kind: "github", repo: "owner/app", base: "gone" }), "main", "feat: add the feature", () => {})).rejects.toThrow("No pude clonar");
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it("refuses to ship a task the way it was not created for", async () => {
    const { origin, patch } = setup();
    await expect(shipper(patch, () => origin).shipper.ship(task({ kind: "github", repo: "owner/app", base: "main" }), "new", "feat: x", () => {})).rejects.toThrow(
      "no se publica de esa forma",
    );
  });
});

/** Commits `files` onto `branch` of the origin, as someone working on GitHub would. */
function pushAs(root: string, origin: string, branch: string, files: Record<string, string>, message: string): string {
  const dir = mkdtempSync(join(root, "elsewhere-"));
  run(dir, "clone", "--quiet", "--branch", branch, origin, ".");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  run(dir, "add", "-A");
  run(dir, "commit", "--quiet", "-m", message);
  run(dir, "push", "--quiet", "origin", `HEAD:${branch}`);
  return run(dir, "rev-parse", "HEAD").trim();
}

/** A Construir session's whole work against the latest base: what each of its publications carries. */
function sessionWork(root: string, origin: string, files: Record<string, string>): string {
  const dir = mkdtempSync(join(root, "session-"));
  run(dir, "clone", "--quiet", "--branch", "main", origin, ".");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  run(dir, "add", "-A");
  return run(dir, "diff", "--binary", "--cached");
}

const BRANCH = "jarvis/construir-abc";
const target = { kind: "github" as const, repo: "owner/app", base: "main", branch: BRANCH };
const isAncestor = (origin: string, ancestor: string, ref: string) => {
  try {
    run(origin, "merge-base", "--is-ancestor", ancestor, ref);
    return true;
  } catch {
    return false;
  }
};

describe("ProjectShipper on a pull request that already has a branch", () => {
  it("adds a commit on top of the branch without force-pushing, keeps what others pushed there and keeps the pull request's diff to the session's work", async () => {
    const { root, origin } = setup();
    let patch = sessionWork(root, origin, { "one.ts": "export const one = 1;\n" });
    const { shipper: ship, pulls } = shipper(() => patch, () => origin);
    const first = await ship.ship(task(target), "pr", "feat: add one", () => {});
    const reviewer = pushAs(root, origin, BRANCH, { "reviewer.ts": "export const note = 'sugerencia';\n" }, "Apply suggestion from review");
    pushAs(root, origin, "main", { "other.ts": "export const other = true;\n" }, "feat: someone else's change");

    patch = sessionWork(root, origin, { "one.ts": "export const one = 11;\n", "two.ts": "export const two = 2;\n" });
    const second = await ship.ship(task(target), "pr", "feat: add two", () => {}, first.commit);

    expect(second).toMatchObject({ kind: "pr", message: expect.stringContaining("el PR ya estaba abierto") });
    expect(run(origin, "rev-parse", BRANCH).trim()).toBe(second.commit);
    expect(isAncestor(origin, first.commit, BRANCH)).toBe(true);
    expect(isAncestor(origin, reviewer, BRANCH)).toBe(true);
    expect(run(origin, "show", `${BRANCH}:one.ts`)).toBe("export const one = 11;\n");
    expect(run(origin, "show", `${BRANCH}:reviewer.ts`)).toContain("sugerencia");
    expect(run(origin, "diff", "--name-only", `main...${BRANCH}`).split("\n").filter(Boolean).sort()).toEqual(["one.ts", "reviewer.ts", "two.ts"]);
    expect(pulls).toHaveLength(1);
    expect(run(origin, "log", "--format=%s", BRANCH).split("\n").filter(Boolean)).toEqual(expect.arrayContaining(["feat: add one", "feat: add two", "Apply suggestion from review"]));
  });

  it("stops without touching the branch when someone pushed a change there that collides with this one", async () => {
    const { root, origin } = setup();
    let patch = sessionWork(root, origin, { "one.ts": "export const one = 1;\n" });
    const { shipper: ship } = shipper(() => patch, () => origin);
    const first = await ship.ship(task(target), "pr", "feat: add one", () => {});
    const theirs = pushAs(root, origin, BRANCH, { "one.ts": "export const one = 100;\n" }, "fix: their one");

    patch = sessionWork(root, origin, { "one.ts": "export const one = 11;\n" });
    await expect(ship.ship(task(target), "pr", "fix: our one", () => {}, first.commit)).rejects.toMatchObject({ step: "merge", message: expect.stringContaining("no los pisé") });
    expect(run(origin, "rev-parse", BRANCH).trim()).toBe(theirs);
  });

  it("never takes over a branch it did not push, and shipping the same change again pushes nothing", async () => {
    const { root, origin, patch } = setup();
    run(origin, "branch", BRANCH, "main");
    const foreign = pushAs(root, origin, BRANCH, { "x.ts": "export const x = 0;\n" }, "feat: someone else's branch");
    const { shipper: ship } = shipper(patch, () => origin);
    await expect(ship.ship(task(target), "pr", "feat: add the feature", () => {})).rejects.toMatchObject({ step: "push", message: expect.stringContaining("no la piso") });
    expect(run(origin, "rev-parse", BRANCH).trim()).toBe(foreign);

    run(origin, "branch", "-D", BRANCH);
    const first = await ship.ship(task(target), "pr", "feat: add the feature", () => {});
    const steps: string[] = [];
    const again = await ship.ship(task(target), "pr", "feat: add the feature", (step) => steps.push(step));
    expect(again.commit).toBe(first.commit);
    expect(steps).not.toContain("push");
    expect(run(origin, "rev-parse", BRANCH).trim()).toBe(first.commit);
  });
});

describe("where a reviewed result ships", () => {
  it("goes onto the base branch only when the agent reported that the repository asks for it", () => {
    const github = { kind: "github" as const, repo: "owner/app", base: "main" };
    const report = (to?: "base" | "pull_request") => ({ ...task(github).report!, ...(to ? { destination: { to, reason: "CLAUDE.md" } } : {}) });
    expect(shipKind({ target: github, report: report() })).toBe("pr");
    expect(shipKind({ target: github, report: report("pull_request") })).toBe("pr");
    expect(shipKind({ target: github, report: report("base") })).toBe("main");
    expect(shipKind({ target: { kind: "new", name: "mi-app" }, report: report("base") })).toBe("new");
  });
});

describe("repository names", () => {
  it("accepts owner/name and GitHub URLs, and nothing else", () => {
    expect(parseRepo("owner/app")).toBe("owner/app");
    expect(parseRepo("https://github.com/owner/app.git")).toBe("owner/app");
    expect(parseRepo("github.com/owner/app/tree/main/src")).toBe("owner/app");
    expect(parseRepo("https://gitlab.com/owner/app")).toBeUndefined();
    expect(parseRepo("owner")).toBeUndefined();
    expect(projectSlug("Owner/My.App")).toBe("gh-owner-my-app");
  });
});
