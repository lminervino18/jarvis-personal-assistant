import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/** The secret part of an app's URL; it is also its container's name on the apps network. */
export const APP_SECRET = /^[a-z0-9]{24}$/;

export const AppRequest = z.object({
  id: z.uuid(),
  /** A stop archives code and data; a delete leaves nothing, not even earlier archives. */
  kind: z.enum(["deploy", "stop", "delete"]),
  appId: z.number().int().positive(),
  secret: z.string().regex(APP_SECRET),
  version: z.number().int().min(0),
  tarSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  requestedAt: z.iso.datetime(),
  signature: z.string().regex(/^[0-9a-f]{64}$/),
});
export type AppRequest = z.infer<typeof AppRequest>;

export const AppResult = z.object({
  id: z.uuid(),
  status: z.enum(["live", "stopped", "failed"]),
  message: z.string().max(600).optional(),
  archive: z.string().max(200).optional(),
  at: z.iso.datetime(),
});
export type AppResult = z.infer<typeof AppResult>;

function signedText(request: Omit<AppRequest, "signature">): string {
  return [request.id, request.kind, request.appId, request.secret, request.version, request.tarSha256 ?? "", request.requestedAt].join("\n");
}

export function signAppRequest(key: string, request: Omit<AppRequest, "signature">): string {
  return createHmac("sha256", key).update(signedText(request)).digest("hex");
}

export function verifyAppRequest(key: string, request: AppRequest): boolean {
  const expected = Buffer.from(signAppRequest(key, request), "hex");
  const given = Buffer.from(request.signature, "hex");
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * The folder the server and the host share for apps: the server writes signed requests (with
 * the app's code as a tarball for a deploy), the host writes results and keeps the archives of
 * apps taken down.
 */
export class AppSpool {
  readonly requestsDir: string;
  readonly resultsDir: string;
  readonly archiveDir: string;

  constructor(
    readonly dir: string,
    private readonly signingKey: string,
  ) {
    this.requestsDir = join(dir, "requests");
    this.resultsDir = join(dir, "results");
    this.archiveDir = join(dir, "archive");
  }

  available(): boolean {
    return this.signingKey.length >= 32 && existsSync(this.requestsDir) && existsSync(this.resultsDir);
  }

  tarPath(id: string): string {
    return join(this.requestsDir, `${id}.tar.gz`);
  }

  /** Writes a request; for a deploy its tarball must already be at `tarPath(id)`. */
  submit(input: Omit<AppRequest, "signature">): AppRequest {
    const request: AppRequest = { ...input, signature: signAppRequest(this.signingKey, input) };
    mkdirSync(this.requestsDir, { recursive: true });
    const pending = join(this.requestsDir, `.${request.id}.json`);
    writeFileSync(pending, JSON.stringify(request), { mode: 0o640 });
    renameSync(pending, join(this.requestsDir, `${request.id}.json`));
    return request;
  }

  result(id: string): AppResult | undefined {
    const path = join(this.resultsDir, `${id}.json`);
    if (!existsSync(path)) return undefined;
    try {
      const parsed = AppResult.safeParse(JSON.parse(readFileSync(path, "utf8")));
      return parsed.success && parsed.data.id === id ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }
}
