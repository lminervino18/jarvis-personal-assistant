import { describe, expect, it } from "vitest";
import { GitHubClient, GitHubError } from "./github-client.js";

/** A GitHub API that answers each path from `routes`, and 404 otherwise. */
function client(routes: Record<string, unknown>, seen: string[] = []) {
  const fetchFn = (async (url: string) => {
    const path = new URL(url).pathname + new URL(url).search;
    seen.push(path);
    const body = routes[path];
    return body === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  return new GitHubClient({ clientId: "id", clientSecret: "secret", redirectUri: "https://example.test/cb" }, fetchFn);
}

const branch = "/repos/owner/app/branches/main";
const rules = "/repos/owner/app/rules/branches/main?per_page=100";

describe("GitHubClient.requiresPullRequest", () => {
  it("says a protected branch takes no direct push, without asking for its rules", async () => {
    const seen: string[] = [];
    expect(await client({ [branch]: { protected: true } }, seen).requiresPullRequest("t", "owner/app", "main")).toBe(true);
    expect(seen).toEqual([branch]);
  });

  it("says so for a ruleset that requires a pull request, and not for other rules", async () => {
    expect(await client({ [branch]: { protected: false }, [rules]: [{ type: "deletion" }, { type: "pull_request" }] }).requiresPullRequest("t", "owner/app", "main")).toBe(true);
    expect(await client({ [branch]: { protected: false }, [rules]: [{ type: "deletion" }] }).requiresPullRequest("t", "owner/app", "main")).toBe(false);
  });

  it("goes on without the rules when GitHub will not list them, but not when it is down", async () => {
    expect(await client({ [branch]: { protected: false } }).requiresPullRequest("t", "owner/app", "main")).toBe(false);
    const status = (code: number) =>
      new GitHubClient({ clientId: "id", clientSecret: "secret", redirectUri: "https://example.test/cb" }, (async (url: string) =>
        new URL(url).pathname.includes("/rules/") ? new Response("{}", { status: code }) : new Response(JSON.stringify({ protected: false }), { status: 200 })) as unknown as typeof fetch);
    expect(await status(403).requiresPullRequest("t", "owner/app", "main")).toBe(false);
    await expect(status(502).requiresPullRequest("t", "owner/app", "main")).rejects.toBeInstanceOf(GitHubError);
  });

  it("keeps the slashes of a branch name in the path, and fails rather than guess when GitHub does not answer", async () => {
    const nested = { "/repos/owner/app/branches/release/v1": { protected: false }, "/repos/owner/app/rules/branches/release/v1?per_page=100": [] };
    expect(await client(nested).requiresPullRequest("t", "owner/app", "release/v1")).toBe(false);
    await expect(client({}).requiresPullRequest("t", "owner/app", "main")).rejects.toBeInstanceOf(GitHubError);
  });
});

describe("GitHubClient.createRepo", () => {
  it("creates the repository in the token's account, or in the organization it is given", async () => {
    const repo = (owner: string) => ({ full_name: `${owner}/app`, html_url: `https://github.com/${owner}/app`, default_branch: "main", private: true, owner: { login: owner }, name: "app" });
    const seen: string[] = [];
    const github = client({ "/user/repos": repo("owner"), "/orgs/estudio-org/repos": repo("estudio-org") }, seen);
    const input = { name: "app", description: "Una app", private: true };
    expect((await github.createRepo("token", input)).full_name).toBe("owner/app");
    expect((await github.createRepo("token", input, "estudio-org")).full_name).toBe("estudio-org/app");
    expect(seen).toEqual(["/user/repos", "/orgs/estudio-org/repos"]);
  });
});

describe("GitHubClient.archiveRepo", () => {
  it("archives a repository, and takes one that is already gone as done", async () => {
    const seen: string[] = [];
    await client({ "/repos/owner/app": { archived: true } }, seen).archiveRepo("token", "owner/app");
    expect(seen).toEqual(["/repos/owner/app"]);
    await expect(client({}).archiveRepo("token", "owner/gone")).resolves.toBeUndefined();
  });
});

describe("GitHubClient pull requests", () => {
  it("finds the open pull request of a branch and merges it by squash", async () => {
    const calls: { path: string; method?: string; body?: string }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname + new URL(url).search;
      calls.push({ path, method: init.method, body: init.body as string | undefined });
      return new Response(JSON.stringify(path.includes("/merge") ? { merged: true } : [{ number: 4 }]), { status: 200 });
    }) as unknown as typeof fetch;
    const github = new GitHubClient({ clientId: "id", clientSecret: "secret", redirectUri: "https://example.test/cb" }, fetchFn);
    expect(await github.openPull("t", "owner/app", "jarvis/x")).toBe(4);
    await github.mergePull("t", "owner/app", 4);
    expect(calls[0]?.path).toBe("/repos/owner/app/pulls?state=open&head=owner%3Ajarvis%2Fx");
    expect(calls[1]).toMatchObject({ path: "/repos/owner/app/pulls/4/merge", method: "PUT", body: JSON.stringify({ merge_method: "squash" }) });
  });
});
