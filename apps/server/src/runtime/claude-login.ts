import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { isLinkedAccountId } from "./claude-accounts.js";

const SDK = "@anthropic-ai/claude-agent-sdk";
const LOGIN_LINK = /https:\/\/\S+\/oauth\/authorize\?\S+/;
const START_TIMEOUT_MS = 20_000;
const FINISH_TIMEOUT_MS = 60_000;
const PENDING_TTL_MS = 10 * 60_000;
const COMMAND_TIMEOUT_MS = 15_000;

/** The Claude Code binary the Agent SDK ships for this machine, the same one every query starts; undefined when it is missing. */
export function bundledClaudeBinary(): string | undefined {
  try {
    const sdkEntry = createRequire(import.meta.url).resolve(SDK);
    return createRequire(sdkEntry).resolve(`${SDK}-${process.platform}-${process.arch}/claude`);
  } catch {
    return undefined;
  }
}

/** What a login folder says about its account; only a Claude subscription login counts as logged in. */
export interface ClaudeLoginStatus {
  loggedIn: boolean;
  email?: string;
  plan?: string;
  org?: string;
}

export interface LinkedAccount extends ClaudeLoginStatus {
  id: string;
}

export function parseLoginStatus(stdout: string): ClaudeLoginStatus {
  const value = JSON.parse(stdout) as Record<string, unknown>;
  const text = (key: string) => (typeof value[key] === "string" && value[key] ? (value[key] as string) : undefined);
  const email = text("email");
  const plan = text("subscriptionType");
  const org = text("orgName");
  return { loggedIn: value.loggedIn === true && value.authMethod === "claude.ai", ...(email ? { email } : {}), ...(plan ? { plan } : {}), ...(org ? { org } : {}) };
}

interface PendingLogin {
  id: string;
  dir: string;
  child: ChildProcessWithoutNullStreams;
  timer: NodeJS.Timeout;
}

export interface ClaudeAccountLinkerOptions {
  binary: string;
  /** The folder that holds one login folder per linked account. */
  root: string;
  /** The environment for a Claude Code command that works on one login folder. */
  env(configDir: string): Record<string, string>;
}

/**
 * Links Claude accounts from Configuración with Claude Code's own login: it starts `claude auth login` in a
 * new folder, hands over the link the owner opens to authorize, and finishes with the code that page shows.
 * One login at a time; an abandoned one is dropped after ten minutes.
 */
export class ClaudeAccountLinker {
  private pending?: PendingLogin;

  constructor(private readonly options: ClaudeAccountLinkerOptions) {}

  async start(email?: string): Promise<{ url: string }> {
    this.cancel();
    const id = randomBytes(6).toString("hex");
    const dir = join(this.options.root, id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const child = spawn(this.options.binary, ["auth", "login", "--claudeai", ...(email ? ["--email", email] : [])], { env: this.options.env(dir), stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => undefined);
    const timer = setTimeout(() => this.cancel(), PENDING_TTL_MS);
    timer.unref();
    const pending: PendingLogin = { id, dir, child, timer };
    this.pending = pending;
    try {
      return { url: await this.link(child) };
    } catch (error) {
      if (this.pending === pending) this.cancel();
      throw error;
    }
  }

  /** Finishes the pending login with the code the authorization page shows. */
  async finish(code: string): Promise<LinkedAccount> {
    const pending = this.pending;
    if (!pending) throw new Error("no pending login");
    this.pending = undefined;
    clearTimeout(pending.timer);
    try {
      const exited = pending.child.exitCode !== null ? Promise.resolve(pending.child.exitCode) : new Promise<number | null>((resolve) => pending.child.once("exit", resolve));
      pending.child.stdin.end(`${code}\n`);
      const exitCode = await Promise.race([exited, new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), FINISH_TIMEOUT_MS).unref())]);
      if (exitCode !== 0) throw new Error(exitCode === "timeout" ? "login did not finish" : "login refused the code");
      const status = await this.status(pending.dir);
      if (!status.loggedIn) throw new Error("login left no Claude subscription session");
      return { id: pending.id, ...status };
    } catch (error) {
      pending.child.kill("SIGKILL");
      rmSync(pending.dir, { recursive: true, force: true });
      throw error;
    }
  }

  cancel(): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    clearTimeout(pending.timer);
    pending.child.kill("SIGKILL");
    rmSync(pending.dir, { recursive: true, force: true });
  }

  async status(configDir: string): Promise<ClaudeLoginStatus> {
    const { stdout } = await this.run(["auth", "status", "--json"], configDir);
    return parseLoginStatus(stdout);
  }

  /** Signs a linked account out and deletes its folder. */
  async unlink(id: string): Promise<void> {
    if (!isLinkedAccountId(id)) throw new Error("not a linked account");
    const dir = join(this.options.root, id);
    await this.run(["auth", "logout"], dir).catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }

  private link(child: ChildProcessWithoutNullStreams): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error("login gave no link")), START_TIMEOUT_MS);
      const read = (chunk: Buffer) => {
        output += chunk.toString();
        const match = LOGIN_LINK.exec(output);
        if (!match) return;
        clearTimeout(timer);
        resolve(match[0]);
      };
      child.stdout.on("data", read);
      child.stderr.on("data", read);
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("login ended before giving a link"));
      });
    });
  }

  private run(args: string[], configDir: string): Promise<{ code: number | null; stdout: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.options.binary, args, { env: this.options.env(configDir), stdio: ["ignore", "pipe", "ignore"] });
      let stdout = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), COMMAND_TIMEOUT_MS);
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        resolve({ code, stdout });
      });
    });
  }
}
