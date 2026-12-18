import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { registerClaudeAccountRoutes } from "./claude-account-routes.js";
import { ClaudeAccounts, ORIGINAL_ACCOUNT } from "./claude-accounts.js";
import type { ClaudeAccountLinker, LinkedAccount } from "./claude-login.js";
import { AccountPlanUsage } from "./plan-usage.js";

const TEAM = "aaaaaaaaaaaa";
const owner = { "x-owner": "yes" };

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

async function setup(linked: LinkedAccount | Error = { id: TEAM, loggedIn: true, email: "team@example.test", plan: "team", org: "Example Org" }) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-claude-account-routes-"));
  dirs.push(dir);
  const accounts = new ClaudeAccounts({ listPath: join(dir, "list.json"), statePath: join(dir, "state.json"), root: join(dir, "logins") });
  const calls: string[] = [];
  const linker = {
    start: async (email?: string) => (calls.push(`start ${email ?? ""}`), { url: "https://claude.example.test/oauth/authorize?x=1" }),
    finish: async (code: string) => {
      calls.push(`finish ${code}`);
      if (linked instanceof Error) throw linked;
      return linked;
    },
    cancel: () => void calls.push("cancel"),
    unlink: async (id: string) => void calls.push(`unlink ${id}`),
  } as unknown as ClaudeAccountLinker;
  let changes = 0;
  const app = Fastify();
  registerClaudeAccountRoutes(app, { requireOwner: (request) => request.headers["x-owner"] === "yes" }, { accounts, usage: new AccountPlanUsage(dir), linker, changed: () => void changes++ });
  await app.ready();
  return { app, accounts, calls, changes: () => changes };
}

describe("Claude account routes", () => {
  it("shows the original account in use until the owner links another", async () => {
    const { app } = await setup();
    expect((await app.inject({ method: "GET", url: "/api/ai/claude/accounts" })).statusCode).toBe(401);
    const response = await app.inject({ method: "GET", url: "/api/ai/claude/accounts", headers: owner });
    expect(response.json()).toEqual({ accounts: [{ id: ORIGINAL_ACCOUNT, enabled: true, inUse: true }] });
  });

  it("links an account with the code from Claude's page and puts it after the others", async () => {
    const { app, calls, changes } = await setup();
    const started = await app.inject({ method: "POST", url: "/api/ai/claude/accounts/link", headers: owner, payload: { email: "team@example.test" } });
    expect(started.json()).toEqual({ url: "https://claude.example.test/oauth/authorize?x=1" });
    const finished = await app.inject({ method: "POST", url: "/api/ai/claude/accounts/link/code", headers: owner, payload: { code: "  good-code#state  " } });
    expect(finished.statusCode).toBe(200);
    expect(finished.json()).toMatchObject({
      linked: TEAM,
      accounts: [
        { id: ORIGINAL_ACCOUNT, inUse: true },
        { id: TEAM, enabled: true, email: "team@example.test", plan: "team", org: "Example Org", inUse: false },
      ],
    });
    expect(calls).toEqual(["start team@example.test", "finish good-code#state"]);
    expect(changes()).toBe(1);
  });

  it("does not link the same account twice", async () => {
    const { app, accounts, calls } = await setup({ id: "bbbbbbbbbbbb", loggedIn: true, email: "team@example.test", org: "Example Org" });
    accounts.save([{ id: ORIGINAL_ACCOUNT, enabled: true }, { id: TEAM, enabled: true, email: "team@example.test", org: "Example Org" }]);
    const response = await app.inject({ method: "POST", url: "/api/ai/claude/accounts/link/code", headers: owner, payload: { code: "good-code#state" } });
    expect(response.statusCode).toBe(409);
    expect(calls).toContain("unlink bbbbbbbbbbbb");
    expect(accounts.list()).toHaveLength(2);
  });

  it("says the login failed without passing on why", async () => {
    const { app } = await setup(new Error("login refused the code"));
    const response = await app.inject({ method: "POST", url: "/api/ai/claude/accounts/link/code", headers: owner, payload: { code: "wrong-code-123" } });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({ error: "login_failed" });
  });

  it("uses the account the owner puts first and never leaves Claude without one", async () => {
    const { app, accounts } = await setup();
    accounts.save([{ id: ORIGINAL_ACCOUNT, enabled: true }, { id: TEAM, enabled: true }]);
    const reordered = await app.inject({ method: "PUT", url: "/api/ai/claude/accounts", headers: owner, payload: { accounts: [{ id: TEAM, enabled: true }, { id: ORIGINAL_ACCOUNT, enabled: false }] } });
    expect(reordered.json().accounts).toMatchObject([{ id: TEAM, inUse: true }, { id: ORIGINAL_ACCOUNT, enabled: false, inUse: false }]);
    const none = await app.inject({ method: "PUT", url: "/api/ai/claude/accounts", headers: owner, payload: { accounts: [{ id: TEAM, enabled: false }, { id: ORIGINAL_ACCOUNT, enabled: false }] } });
    expect(none.statusCode).toBe(409);
    const stale = await app.inject({ method: "PUT", url: "/api/ai/claude/accounts", headers: owner, payload: { accounts: [{ id: ORIGINAL_ACCOUNT, enabled: true }] } });
    expect(stale.json()).toEqual({ error: "accounts_changed" });
    const lastOne = await app.inject({ method: "DELETE", url: `/api/ai/claude/accounts/${TEAM}`, headers: owner });
    expect(lastOne.json()).toEqual({ error: "last_enabled_account" });
  });

  it("unlinks a linked account but never the original one", async () => {
    const { app, accounts, calls } = await setup();
    accounts.save([{ id: ORIGINAL_ACCOUNT, enabled: true }, { id: TEAM, enabled: true }]);
    accounts.rest(TEAM, "login");
    expect((await app.inject({ method: "DELETE", url: `/api/ai/claude/accounts/${ORIGINAL_ACCOUNT}`, headers: owner })).statusCode).toBe(400);
    const response = await app.inject({ method: "DELETE", url: `/api/ai/claude/accounts/${TEAM}`, headers: owner });
    expect(response.json()).toEqual({ accounts: [{ id: ORIGINAL_ACCOUNT, enabled: true, inUse: true }] });
    expect(calls).toEqual([`unlink ${TEAM}`]);
    expect(accounts.resting(TEAM)).toBeUndefined();
  });
});
