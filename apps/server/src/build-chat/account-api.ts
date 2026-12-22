import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { redact } from "../ops/server-ops.js";

export const ACCOUNT_SERVICES = ["github", "vercel"] as const;
export const ACCOUNT_METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const;
export type AccountService = (typeof ACCOUNT_SERVICES)[number];

const BASES: Record<AccountService, string> = { github: "https://api.github.com", vercel: "https://api.vercel.com" };
const OUTPUT_LIMIT = 40_000;
const TIMEOUT_MS = 30_000;

export const AccountRequest = z.object({
  id: z.uuid(),
  service: z.enum(ACCOUNT_SERVICES),
  method: z.enum(ACCOUNT_METHODS),
  path: z.string().regex(/^\/[^\s#]{0,1500}$/),
  body: z.record(z.string(), z.unknown()).optional(),
  requestedAt: z.iso.datetime(),
});
export type AccountRequest = z.infer<typeof AccountRequest>;

export const AccountResult = z.object({ id: z.uuid(), ok: z.boolean(), output: z.string(), at: z.iso.datetime() });
export type AccountResult = z.infer<typeof AccountResult>;

/**
 * Construir's side, in its work folder: it asks for a call to the owner's GitHub or Vercel account and
 * reads the answer. The server makes the call with the stored token, which never reaches the session.
 */
export class AccountApiSpool {
  constructor(private readonly dir: string) {}

  available(): boolean {
    try {
      mkdirSync(join(this.dir, "requests"), { recursive: true });
      mkdirSync(join(this.dir, "results"), { recursive: true });
      return true;
    } catch {
      return false;
    }
  }

  submit(input: Omit<AccountRequest, "requestedAt">, now: Date): AccountRequest {
    const request = AccountRequest.parse({ ...input, requestedAt: now.toISOString() });
    const pending = join(this.dir, "requests", `.${request.id}.json`);
    writeFileSync(pending, JSON.stringify(request), { mode: 0o640 });
    renameSync(pending, join(this.dir, "requests", `${request.id}.json`));
    return request;
  }

  forget(id: string): void {
    rmSync(join(this.dir, "results", `${id}.json`), { force: true });
  }

  result(id: string): AccountResult | undefined {
    const path = join(this.dir, "results", `${id}.json`);
    if (!existsSync(path)) return undefined;
    try {
      const parsed = AccountResult.safeParse(JSON.parse(readFileSync(path, "utf8")));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }
}

/** Why a call is never made, whoever asks: buying is the owner's, and a whole repository or project is not deleted from a chat. */
export function accountRefusal(request: Pick<AccountRequest, "service" | "method" | "path">): string | undefined {
  const path = request.path.split("?")[0] ?? "";
  if (request.method === "GET") return undefined;
  if (request.service === "vercel" && /\/(buy|purchase|renew|transfer-in|registrar)(\/|$)/i.test(path)) return "Comprar, renovar o transferir un dominio lo decide Lorenzo: decile cuál es y cuánto sale.";
  if (request.method !== "DELETE") return undefined;
  if (request.service === "github" && /^\/repos\/[^/]+\/[^/]+\/?$/.test(path)) return "Borrar un repositorio entero no se hace desde Construir.";
  if (request.service === "vercel" && /^\/v\d+\/(projects|domains)\/[^/]+\/?$/.test(path)) return "Borrar un proyecto o un dominio entero de Vercel no se hace desde Construir.";
  return undefined;
}

export interface AccountApiDeps {
  token(service: AccountService): string | undefined;
  /** The Vercel team that owns the owner's domain, added to every Vercel call that names none. */
  vercelTeam(): string | undefined;
  fetch?: typeof fetch;
  now?: () => Date;
}

async function call(request: AccountRequest, deps: AccountApiDeps): Promise<{ ok: boolean; output: string }> {
  const refusal = accountRefusal(request);
  if (refusal) return { ok: false, output: refusal };
  const token = deps.token(request.service);
  if (!token) return { ok: false, output: `${request.service === "github" ? "GitHub" : "Vercel"} no está conectado en JARVIS.` };
  const url = new URL(`${BASES[request.service]}${request.path}`);
  const team = request.service === "vercel" ? deps.vercelTeam() : undefined;
  if (team && !url.searchParams.has("teamId")) url.searchParams.set("teamId", team);
  const response = await (deps.fetch ?? fetch)(url, {
    method: request.method,
    headers: {
      authorization: `Bearer ${token}`,
      "user-agent": "jarvis-assistant",
      ...(request.service === "github" ? { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" } : {}),
      ...(request.body ? { "content-type": "application/json" } : {}),
    },
    ...(request.body ? { body: JSON.stringify(request.body) } : {}),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = redact(await response.text()).split(token).join("[oculto]");
  return { ok: response.ok, output: `HTTP ${response.status}\n${text.length > OUTPUT_LIMIT ? `${text.slice(0, OUTPUT_LIMIT)}…` : text}` };
}

/**
 * Run by the server: answers every waiting request once. A request leaves the folder before its call
 * starts, so a restart in the middle never repeats a call that may already have changed something.
 */
export async function answerAccountRequests(dir: string, deps: AccountApiDeps): Promise<void> {
  const requests = join(dir, "requests");
  const names = existsSync(requests) ? readdirSync(requests).filter((name) => !name.startsWith(".") && name.endsWith(".json")).sort() : [];
  for (const name of names) {
    const path = join(requests, name);
    let request: AccountRequest | undefined;
    try {
      const parsed = AccountRequest.safeParse(JSON.parse(readFileSync(path, "utf8")));
      request = parsed.success && name === `${parsed.data.id}.json` ? parsed.data : undefined;
    } catch {
      request = undefined;
    }
    rmSync(path, { force: true });
    if (!request) continue;
    const outcome = await call(request, deps).catch((error: unknown) => ({ ok: false, output: redact(error instanceof Error ? error.message : String(error)) }));
    const result: AccountResult = { id: request.id, ...outcome, at: (deps.now?.() ?? new Date()).toISOString() };
    mkdirSync(join(dir, "results"), { recursive: true });
    const pending = join(dir, "results", `.${request.id}.json`);
    writeFileSync(pending, JSON.stringify(result), { mode: 0o640 });
    renameSync(pending, join(dir, "results", `${request.id}.json`));
  }
}
