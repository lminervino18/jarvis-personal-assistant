import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ClaudeAccountLinker, parseLoginStatus } from "./claude-login.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const [command, action] = process.argv.slice(2);
const session = path.join(process.env.CLAUDE_CONFIG_DIR, "session.json");
if (command !== "auth") process.exit(2);
if (action === "login") {
  const email = process.argv.includes("--email") ? process.argv[process.argv.indexOf("--email") + 1] : "";
  process.stdout.write("Opening browser to sign in…\\nIf the browser didn't open, visit: https://claude.example.test/cai/oauth/authorize?code=true&client_id=x&login_hint=" + encodeURIComponent(email) + "\\nPaste code here if prompted > ");
  let input = "";
  process.stdin.on("data", (chunk) => (input += chunk));
  process.stdin.on("end", () => {
    if (input.trim() !== "good-code#state") process.exit(1);
    fs.writeFileSync(session, JSON.stringify({ email: email || "owner@example.test" }));
    process.exit(0);
  });
} else if (action === "status") {
  const login = fs.existsSync(session) ? JSON.parse(fs.readFileSync(session, "utf8")) : undefined;
  process.stdout.write(JSON.stringify(login ? { loggedIn: true, authMethod: "claude.ai", email: login.email, orgName: "Example Org", subscriptionType: "team" } : { loggedIn: false, authMethod: "none" }));
  process.exit(login ? 0 : 1);
} else if (action === "logout") {
  fs.rmSync(session, { force: true });
}
`;

function linker() {
  const root = mkdtempSync(join(tmpdir(), "jarvis-claude-login-"));
  dirs.push(root);
  const binary = join(root, "fake-claude");
  writeFileSync(binary, FAKE_CLAUDE);
  chmodSync(binary, 0o700);
  const accounts = join(root, "accounts");
  return { accounts, linker: new ClaudeAccountLinker({ binary, root: accounts, env: (configDir) => ({ PATH: process.env.PATH ?? "", CLAUDE_CONFIG_DIR: configDir }) }) };
}

it("links an account with the link Claude gives and the code its page shows", async () => {
  const { accounts, linker: login } = linker();
  const { url } = await login.start("team@example.test");
  expect(url).toBe("https://claude.example.test/cai/oauth/authorize?code=true&client_id=x&login_hint=team%40example.test");
  const linked = await login.finish("good-code#state");
  expect(linked).toMatchObject({ loggedIn: true, email: "team@example.test", plan: "team", org: "Example Org" });
  expect(linked.id).toMatch(/^[a-f0-9]{12}$/);
  expect(await login.status(join(accounts, linked.id))).toMatchObject({ loggedIn: true });
  await login.unlink(linked.id);
  expect(existsSync(join(accounts, linked.id))).toBe(false);
});

it("drops the half-made folder when Claude refuses the code", async () => {
  const { accounts, linker: login } = linker();
  await login.start();
  await expect(login.finish("wrong-code")).rejects.toThrow("login refused the code");
  expect(readdirSync(accounts)).toEqual([]);
  await expect(login.finish("good-code#state")).rejects.toThrow("no pending login");
});

it("keeps only the latest login the owner started", async () => {
  const { accounts, linker: login } = linker();
  await login.start();
  await login.start();
  expect(readdirSync(accounts)).toHaveLength(1);
  login.cancel();
  expect(readdirSync(accounts)).toEqual([]);
});

it("counts only a Claude subscription login as linked", () => {
  expect(parseLoginStatus(JSON.stringify({ loggedIn: true, authMethod: "oauth_token", email: "x@example.test" }))).toEqual({ loggedIn: false, email: "x@example.test" });
  expect(parseLoginStatus(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "pro" }))).toEqual({ loggedIn: true, plan: "pro" });
});

it("refuses to sign out anything but a linked account's folder", async () => {
  const { linker: login } = linker();
  await expect(login.unlink("../original")).rejects.toThrow("not a linked account");
});
