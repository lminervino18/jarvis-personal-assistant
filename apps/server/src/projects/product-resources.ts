import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type Database from "better-sqlite3";
import type { TokenCipher } from "../crypto/token-cipher.js";
import { z } from "zod";
import { GOOGLE_RETURN, type ProductProviders } from "../integrations/product-providers.js";
import { ProviderError } from "../integrations/provider-api.js";
import type { DatabaseUsage } from "../integrations/neon/neon-client.js";
import { r2Endpoint, type FilesUsage } from "../integrations/r2/r2-client.js";
import type { ServiceAccountStore } from "../integrations/service-accounts.js";
import type { EnvVariable, VercelClient } from "../integrations/vercel/vercel-client.js";

/** The file at the root of a product's repository that says which resources of its own it needs. */
export const RESOURCES_FILE = "ovante.json";
const REVIEW_BRANCH = "revision";
const TARGETS = ["production", "preview"] as const;
const PREFIX = { production: "produccion", preview: "revision" } as const;

const Manifest = z.object({ resources: z.array(z.enum(["database", "files", "mail", "google"])).default([]) });
const State = z.object({
  neonProject: z.string().optional(),
  bucket: z.string().optional(),
  bucketKey: z.string().optional(),
  filesReady: z.boolean().default(false),
  /** The key the studio calls the product's own routes with, encrypted. */
  accessKey: z.string().optional(),
});
type State = z.infer<typeof State>;

export interface ProductNeeds {
  database: boolean;
  files: boolean;
  mail?: boolean;
  google?: boolean;
}

const context = (name: string) => `product-resources:${name}`;

/** A product asked for a resource the studio's accounts cannot give; the message is safe to show. */
export class ResourceError extends Error {}

/** What the product's `ovante.json` asks for; nothing when the file is missing, and an error when it cannot be read. */
export function readNeeds(work: string): ProductNeeds {
  const file = join(work, RESOURCES_FILE);
  if (!existsSync(file)) return { database: false, files: false };
  let manifest: z.infer<typeof Manifest>;
  try {
    manifest = Manifest.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    throw new ResourceError(`${RESOURCES_FILE} no se puede leer: tiene que ser {"resources": ["database", "files", "mail", "google"]} con los recursos que el producto usa.`);
  }
  return { database: manifest.resources.includes("database"), files: manifest.resources.includes("files"), mail: manifest.resources.includes("mail"), google: manifest.resources.includes("google") };
}

/** The framework Vercel builds the project with, read from its dependencies. */
export function frameworkOf(work: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(work, "package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const packages = { ...manifest.devDependencies, ...manifest.dependencies };
    return "next" in packages ? "nextjs" : "astro" in packages ? "astro" : undefined;
  } catch {
    return undefined;
  }
}

/** Cloudflare takes some seconds to accept a key it has just made: a build that started at once got «Unauthorized» from its bucket. */
const KEY_SETTLE_MS = process.env.VITEST ? 0 : 30_000;

export interface ProductUsage {
  database?: DatabaseUsage;
  files?: FilesUsage;
}

export interface ProductResourcesDeps {
  db: Database.Database;
  providers: Pick<ProductProviders, "neon" | "r2" | "neonKey" | "r2Account" | "mail" | "googleClient">;
  vercel: Pick<VercelClient, "ensureProject" | "setEnv">;
  accounts: Pick<ServiceAccountStore, "token" | "get">;
  cipher: Pick<TokenCipher, "encrypt" | "decrypt">;
}

/**
 * Gives a product the resources of its own that its `ovante.json` asks for, in the studio's accounts: a
 * Neon project with a branch for production and one for review, and an R2 bucket with a key that opens
 * only that bucket. Their addresses and keys go straight to the product's Vercel project as variables,
 * before its first deployment, with a secret to sign sessions (`APP_SECRET`), the one Vercel sends with the
 * product's scheduled calls (`CRON_SECRET`) and the key its own routes accept from the studio (`OVANTE_KEY`,
 * the only one kept here, encrypted). A product that asks for `mail` also gets the studio's Resend key and
 * sender (`RESEND_API_KEY`, `MAIL_FROM`) each time, so a rotated key reaches it at its next publication;
 * without a connected Resend account it simply sends no mail. One that asks for `google` gets the studio's
 * Google app the same way (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`). The agents never see them. Running it again
 * creates nothing twice. `product_resources` records what each product holds, so it can be taken down.
 */
export class ProductResources {
  constructor(private readonly deps: ProductResourcesDeps) {}

  async provision(name: string, needs: ProductNeeds, framework: string | undefined, now: Date): Promise<void> {
    if (!needs.database && !needs.files && !needs.mail && !needs.google) return;
    const token = this.deps.accounts.token("vercel");
    if (!token) throw new ResourceError("Vercel no está conectado: el producto no tiene dónde recibir sus variables.");
    const team = this.deps.accounts.get("vercel")?.detail ?? undefined;
    const state = this.state(name);
    const variables: EnvVariable[] = [];
    if (needs.database) variables.push(...(await this.database(name, state, now)));
    if (needs.files) variables.push(...(await this.files(name, state, now)));
    const mail = needs.mail ? this.deps.providers.mail() : undefined;
    if (mail) variables.push(...TARGETS.flatMap((target) => [{ key: "RESEND_API_KEY", value: mail.apiKey, target }, { key: "MAIL_FROM", value: mail.from, target }]));
    const google = needs.google ? this.deps.providers.googleClient() : undefined;
    if (google) variables.push(...TARGETS.flatMap((target) => [{ key: "GOOGLE_CLIENT_ID", value: google.clientId, target }, { key: "GOOGLE_CLIENT_SECRET", value: google.secret, target }, { key: "GOOGLE_REDIRECT_URI", value: GOOGLE_RETURN, target }]));
    const accessKey = state.accessKey ? undefined : randomBytes(32).toString("hex");
    if (accessKey) {
      variables.push(...TARGETS.map((target) => ({ key: "APP_SECRET", value: randomBytes(32).toString("hex"), target })));
      variables.push(...TARGETS.map((target) => ({ key: "CRON_SECRET", value: randomBytes(32).toString("hex"), target })));
      variables.push(...TARGETS.map((target) => ({ key: "OVANTE_KEY", value: accessKey, target })));
    }
    await this.deps.vercel.ensureProject(token, team, name, framework);
    await this.deps.vercel.setEnv(token, team, name, variables);
    this.save(name, { ...state, filesReady: state.filesReady || needs.files, ...(accessKey ? { accessKey: this.deps.cipher.encrypt(accessKey, context(name)) } : {}) }, now);
  }

  /** The key the product's own routes accept from the studio, when it was given one. */
  accessKey(name: string): string | undefined {
    const stored = this.held(name)?.accessKey;
    return stored ? this.deps.cipher.decrypt(stored, context(name)) : undefined;
  }

  /** What `name` is using of its database and its files right now, for the parts it has. */
  async usage(name: string): Promise<ProductUsage> {
    const state = this.held(name);
    const key = this.deps.providers.neonKey();
    const account = this.deps.providers.r2Account();
    const [database, files] = await Promise.all([
      state?.neonProject && key ? this.deps.providers.neon.usage(key, state.neonProject) : undefined,
      state?.bucket && account ? this.deps.providers.r2.usage(account, state.bucket) : undefined,
    ]);
    return { ...(database ? { database } : {}), ...(files ? { files } : {}) };
  }

  /**
   * Takes down what `name` holds in the studio's accounts and forgets it: its Neon project, which Neon
   * keeps for seven days, the key of its bucket, every file in the bucket and the bucket. A bucket too
   * big to empty in one go stays, with the rest already gone, and says so; asking again goes on.
   */
  async release(name: string, now: Date): Promise<void> {
    const state = this.held(name);
    if (!state) return;
    const account = this.deps.providers.r2Account();
    const key = this.deps.providers.neonKey();
    if ((state.bucket && !account) || (state.neonProject && !key)) throw new ResourceError("Falta conectar Neon o Cloudflare R2 para dar de baja lo que este producto tiene ahí.");
    if (state.neonProject && key) {
      await this.deps.providers.neon.deleteProject(key, state.neonProject);
      delete state.neonProject;
      this.save(name, state, now);
    }
    if (state.bucket && account) {
      if (state.bucketKey) await this.deps.providers.r2.revokeKey(account, state.bucketKey);
      delete state.bucketKey;
      state.filesReady = false;
      this.save(name, state, now);
      const { r2 } = this.deps.providers;
      const bucket = state.bucket;
      await r2
        .emptyBucket(account, bucket)
        .then(() => r2.deleteBucket(account, bucket))
        .catch((error: unknown) => {
          if (error instanceof ProviderError && (error.reason === "conflict" || error.reason === "rejected")) throw new ResourceError(`El bucket ${bucket} todavía tiene archivos por borrar: volvé a pedir la baja en unos minutos. La base de datos y la clave ya no existen.`);
          throw error;
        });
    }
    this.deps.db.prepare("DELETE FROM product_resources WHERE name = ?").run(name);
  }

  /** What `name` holds in the studio's accounts, when it was ever given something. */
  held(name: string): State | undefined {
    const row = this.deps.db.prepare("SELECT state_json FROM product_resources WHERE name = ?").get(name) as { state_json: string } | undefined;
    return row ? State.parse(JSON.parse(row.state_json)) : undefined;
  }

  private async database(name: string, state: State, now: Date): Promise<EnvVariable[]> {
    const key = this.deps.providers.neonKey();
    if (!key) throw new ResourceError("El producto pide una base de datos y Neon no está conectado en Configuración › Productos de Ovante.");
    const { neon } = this.deps.providers;
    state.neonProject ??= await neon.ensureProject(key, name);
    this.save(name, state, now);
    const project = state.neonProject;
    const branches = { production: await neon.defaultBranch(key, project), preview: await neon.ensureBranch(key, project, REVIEW_BRANCH) };
    const variables: EnvVariable[] = [];
    for (const target of TARGETS) {
      variables.push({ key: "DATABASE_URL", value: await neon.connectionUri(key, project, branches[target], true), target });
      variables.push({ key: "DATABASE_URL_UNPOOLED", value: await neon.connectionUri(key, project, branches[target], false), target });
    }
    return variables;
  }

  private async files(name: string, state: State, now: Date): Promise<EnvVariable[]> {
    const account = this.deps.providers.r2Account();
    if (!account) throw new ResourceError("El producto pide lugar para archivos y Cloudflare R2 no está conectado en Configuración › Productos de Ovante.");
    const { r2 } = this.deps.providers;
    await r2.ensureBucket(account, name);
    await r2.allowUploads(account, name, ["*"]);
    state.bucket = name;
    if (state.filesReady) return [];
    if (state.bucketKey) await r2.revokeKey(account, state.bucketKey);
    const key = await r2.createBucketKey(account, name, `producto-${name}`);
    state.bucketKey = key.id;
    this.save(name, state, now);
    await sleep(KEY_SETTLE_MS);
    const shared = { S3_BUCKET: name, S3_ENDPOINT: r2Endpoint(account.accountId), S3_REGION: "auto", S3_ACCESS_KEY_ID: key.accessKeyId, S3_SECRET_ACCESS_KEY: key.secretAccessKey };
    return TARGETS.flatMap((target) => Object.entries({ ...shared, S3_PREFIX: PREFIX[target] }).map(([variable, value]) => ({ key: variable, value, target })));
  }

  private state(name: string): State {
    return this.held(name) ?? State.parse({});
  }

  private save(name: string, state: State, now: Date): void {
    const at = now.toISOString();
    this.deps.db
      .prepare("INSERT INTO product_resources (name, state_json, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at")
      .run(name, JSON.stringify(state), at, at);
  }
}
