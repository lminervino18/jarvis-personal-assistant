import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

/** The account JARVIS was set up with: the chat and the runner keep their own token and folder for it. */
export const ORIGINAL_ACCOUNT = "original";

const LINKED_ID = /^[a-f0-9]{12}$/;
const TAGGED_SESSION = /^([a-f0-9]{12}):(.+)$/;
const MIN_REST_MS = 60_000;
const REST_MS: Record<RestReason, number> = { quota: 30 * 60_000, login: 5 * 60_000 };

const AccountSchema = z.object({
  id: z.union([z.literal(ORIGINAL_ACCOUNT), z.string().regex(LINKED_ID)]),
  enabled: z.boolean(),
  email: z.string().max(320).optional(),
  plan: z.string().max(40).optional(),
  org: z.string().max(200).optional(),
});
const AccountList = z.object({ accounts: z.array(AccountSchema).max(20) });
const RestState = z.record(z.string(), z.object({ until: z.number(), reason: z.enum(["quota", "login"]) }));

export type ClaudeAccount = z.infer<typeof AccountSchema>;
export type RestReason = "quota" | "login";
export interface AccountRest {
  until: number;
  reason: RestReason;
}

export function isLinkedAccountId(id: string): boolean {
  return LINKED_ID.test(id);
}

/** The id a Claude session is stored under: a linked account's sessions carry its id, the original account's stay as Claude names them. */
export function tagSession(account: string, native: string): string {
  return account === ORIGINAL_ACCOUNT ? native : `${account}:${native}`;
}

/** The native id to resume when a stored Claude session lives in `account`'s folder; another account cannot resume it. */
export function sessionIn(account: string, sessionId: string | undefined): string | undefined {
  if (!sessionId) return undefined;
  const tagged = TAGGED_SESSION.exec(sessionId);
  const owner = tagged ? tagged[1] : ORIGINAL_ACCOUNT;
  if (owner !== account) return undefined;
  return tagged ? tagged[2] : sessionId;
}

/** The Claude Code environment for an account: a linked one signs in with its own folder, never with the process's token. */
export function accountEnv(env: Record<string, string>, configDir: string | undefined): Record<string, string> {
  if (!configDir) return env;
  const own: Record<string, string> = { ...env, CLAUDE_CONFIG_DIR: configDir };
  delete own.CLAUDE_CODE_OAUTH_TOKEN;
  return own;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  renameSync(tmp, path);
}

/** Each account once, in the owner's order, with the original account always among them. */
function normalize(accounts: readonly ClaudeAccount[]): ClaudeAccount[] {
  const seen = new Set<string>();
  const unique = accounts.filter((account) => !seen.has(account.id) && seen.add(account.id));
  return seen.has(ORIGINAL_ACCOUNT) ? unique : [...unique, { id: ORIGINAL_ACCOUNT, enabled: true }];
}

export interface ClaudeAccountsOptions {
  /** The owner's list. The server writes it; the runner reads the copy in the work folder. */
  listPath: string;
  /** A copy of the list for the runner, written with it. */
  mirrorPath?: string;
  /** Which accounts rest and until when, shared by the chat and the runner. */
  statePath: string;
  /** The folder with one login folder per linked account; without it only the original account works. */
  root?: string;
  now?: () => number;
}

/**
 * The owner's Claude accounts. The first switched-on account that is not resting takes the work; one that
 * runs out of quota or loses its login rests until it can be tried again, so the next one takes over.
 */
export class ClaudeAccounts {
  constructor(private readonly options: ClaudeAccountsOptions) {
    if (options.mirrorPath) writeJson(options.mirrorPath, { accounts: this.list() });
  }

  list(): ClaudeAccount[] {
    const parsed = AccountList.safeParse(readJson(this.options.listPath));
    return normalize(parsed.success ? parsed.data.accounts : []);
  }

  save(accounts: readonly ClaudeAccount[]): ClaudeAccount[] {
    const list = normalize(accounts);
    writeJson(this.options.listPath, { accounts: list });
    if (this.options.mirrorPath) writeJson(this.options.mirrorPath, { accounts: list });
    return list;
  }

  /** Keeps what Claude says about an account's login: its email, plan and organization. */
  describe(id: string, details: { email?: string; plan?: string; org?: string }): void {
    const list = this.list();
    const account = list.find((item) => item.id === id);
    if (!account || (account.email === details.email && account.plan === details.plan && account.org === details.org)) return;
    this.save(list.map((item) => (item.id === id ? { id: item.id, enabled: item.enabled, ...details } : item)));
  }

  /** The switched-on accounts that can work now, in the owner's order. */
  usable(): ClaudeAccount[] {
    const rests = this.rests();
    return this.list().filter((account) => account.enabled && this.reachable(account.id) && !rests[account.id]);
  }

  /** The account that takes the next piece of work. */
  pick(): ClaudeAccount | undefined {
    return this.usable()[0];
  }

  /** A linked account's login folder; the original account keeps the process's own. */
  configDir(id: string): string | undefined {
    return id === ORIGINAL_ACCOUNT || !this.options.root ? undefined : join(this.options.root, id);
  }

  /** Rests an account Claude refused; answers whether another account can take the work now. */
  rest(id: string, reason: RestReason, retryAfterMs?: number): boolean {
    const rests = this.rests();
    rests[id] = { until: this.now() + Math.max(MIN_REST_MS, retryAfterMs ?? REST_MS[reason]), reason };
    this.saveRests(rests);
    return this.pick() !== undefined;
  }

  clear(id: string): void {
    const rests = this.rests();
    if (!rests[id]) return;
    delete rests[id];
    this.saveRests(rests);
  }

  resting(id: string): AccountRest | undefined {
    return this.rests()[id];
  }

  /** Why no account can work and when the first comes back; undefined while one can work. */
  blocked(): { reason: RestReason; retryAt?: number } | undefined {
    if (this.pick()) return undefined;
    const rests = this.rests();
    const resting = this.list().flatMap((account) => (account.enabled && rests[account.id] ? [rests[account.id]!] : []));
    if (!resting.length) return { reason: "login" };
    return { reason: resting.some((rest) => rest.reason === "quota") ? "quota" : "login", retryAt: Math.min(...resting.map((rest) => rest.until)) };
  }

  private reachable(id: string): boolean {
    return id === ORIGINAL_ACCOUNT || this.options.root !== undefined;
  }

  /** The rests still running. */
  private rests(): Record<string, AccountRest> {
    const parsed = RestState.safeParse(readJson(this.options.statePath));
    const now = this.now();
    return Object.fromEntries(Object.entries(parsed.success ? parsed.data : {}).filter(([, rest]) => rest.until > now));
  }

  private saveRests(rests: Record<string, AccountRest>): void {
    try {
      writeJson(this.options.statePath, rests);
    } catch {
      return;
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}
