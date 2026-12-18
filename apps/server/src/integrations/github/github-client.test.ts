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

  it("keeps the slashes of a branch name in the path, and fails rather than guess when GitHub does not answer", async () => {
    const nested = { "/repos/owner/app/branches/release/v1": { protected: false }, "/repos/owner/app/rules/branches/release/v1?per_page=100": [] };
    expect(await client(nested).requiresPullRequest("t", "owner/app", "release/v1")).toBe(false);
    await expect(client({}).requiresPullRequest("t", "owner/app", "main")).rejects.toBeInstanceOf(GitHubError);
  });
});
