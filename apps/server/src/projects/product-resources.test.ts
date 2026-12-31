import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TokenCipher } from "../crypto/token-cipher.js";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { ProviderError } from "../integrations/provider-api.js";
import type { EnvVariable } from "../integrations/vercel/vercel-client.js";
import { frameworkOf, ProductResources, readNeeds, ResourceError, type ProductResourcesDeps } from "./product-resources.js";

const ACCOUNT = { accountId: "0123456789abcdef0123456789abcdef", token: "cfat_synthetic" };
const NOW = new Date("2026-12-28T12:00:00.000Z");

function setup(options: { neon?: boolean; r2?: boolean; envFails?: number; bucketFull?: boolean; mail?: boolean; google?: boolean } = {}) {
  const calls: string[] = [];
  const env: EnvVariable[][] = [];
  const projects: { name: string; framework?: string }[] = [];
  let keys = 0;
  let failures = options.envFails ?? 0;
  const providers = {
    neonKey: () => (options.neon === false ? undefined : "napi_synthetic"),
    r2Account: () => (options.r2 === false ? undefined : ACCOUNT),
    mail: () => (options.mail === false ? undefined : { apiKey: "re_synthetic", from: "pedidos@estudio.example" }),
    googleClient: () => (options.google ? { clientId: "synthetic.apps.googleusercontent.com", secret: "synthetic-secret" } : undefined),
    neon: {
      ensureProject: async (_key: string, name: string) => (calls.push(`neon project ${name}`), "proj-1"),
      defaultBranch: async () => "br-main",
      deleteProject: async (_key: string, project: string) => void calls.push(`delete project ${project}`),
      usage: async () => ({ computeSeconds: 3600, storageBytes: 1000, transferBytes: 10 }),
      ensureBranch: async (_key: string, _project: string, name: string) => (calls.push(`neon branch ${name}`), "br-review"),
      connectionUri: async (_key: string, _project: string, branch: string, pooled: boolean) => `postgresql://synthetic@${branch}${pooled ? "-pooler" : ""}/neondb`,
    },
    r2: {
      ensureBucket: async (_account: unknown, name: string) => void calls.push(`bucket ${name}`),
      allowUploads: async () => undefined,
      createBucketKey: async () => ((keys += 1), calls.push(`key ${keys}`), { id: `key-${keys}`, accessKeyId: `key-${keys}`, secretAccessKey: `secret-${keys}` }),
      revokeKey: async (_account: unknown, id: string) => void calls.push(`revoke ${id}`),
      usage: async () => ({ objects: 6, bytes: 2000 }),
      emptyBucket: async (_account: unknown, name: string) => {
        if (options.bucketFull) throw new ProviderError("r2", "rejected", 429);
        calls.push(`empty bucket ${name}`);
      },
      deleteBucket: async (_account: unknown, name: string) => void calls.push(`delete bucket ${name}`),
    },
  } as unknown as ProductResourcesDeps["providers"];
  const vercel = {
    ensureProject: async (_token: string, _team: string | undefined, name: string, framework?: string) => void projects.push({ name, ...(framework ? { framework } : {}) }),
    setEnv: async (_token: string, _team: string | undefined, _name: string, variables: EnvVariable[]) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("vercel down");
      }
      env.push(variables);
    },
  };
  const accounts = { token: () => "vercel-token", get: () => ({ detail: "team_1" }) } as unknown as ProductResourcesDeps["accounts"];
  const cipher = new TokenCipher(randomBytes(32));
  const resources = new ProductResources({ db: openMigratedDatabase(":memory:", workMigrations), providers, vercel, accounts, cipher });
  return { resources, calls, env, projects };
}

const value = (variables: EnvVariable[], key: string, target: string) => variables.find((variable) => variable.key === key && variable.target === target)?.value;

describe("a product's own resources", () => {
  it("gives production and review their own branch and folder, and the Vercel project its variables before deploying", async () => {
    const { resources, env, projects, calls } = setup();
    await resources.provision("estudio-sur", { database: true, files: true }, "nextjs", NOW);
    expect(projects).toEqual([{ name: "estudio-sur", framework: "nextjs" }]);
    const variables = env[0]!;
    expect(value(variables, "DATABASE_URL", "production")).toBe("postgresql://synthetic@br-main-pooler/neondb");
    expect(value(variables, "DATABASE_URL", "preview")).toBe("postgresql://synthetic@br-review-pooler/neondb");
    expect(value(variables, "DATABASE_URL_UNPOOLED", "preview")).toBe("postgresql://synthetic@br-review/neondb");
    expect(value(variables, "S3_BUCKET", "production")).toBe("estudio-sur");
    expect(value(variables, "S3_ENDPOINT", "preview")).toBe(`https://${ACCOUNT.accountId}.r2.cloudflarestorage.com`);
    expect(value(variables, "S3_SECRET_ACCESS_KEY", "production")).toBe("secret-1");
    expect([value(variables, "S3_PREFIX", "production"), value(variables, "S3_PREFIX", "preview")]).toEqual(["produccion", "revision"]);
    expect(value(variables, "APP_SECRET", "production")).toMatch(/^[0-9a-f]{64}$/);
    expect(value(variables, "APP_SECRET", "preview")).not.toBe(value(variables, "APP_SECRET", "production"));
    expect(value(variables, "CRON_SECRET", "production")).toMatch(/^[0-9a-f]{64}$/);
    expect(value(variables, "CRON_SECRET", "production")).not.toBe(value(variables, "APP_SECRET", "production"));
    expect(calls).toEqual(["neon project estudio-sur", "neon branch revision", "bucket estudio-sur", "key 1"]);
    expect(resources.held("estudio-sur")).toMatchObject({ neonProject: "proj-1", bucket: "estudio-sur", bucketKey: "key-1", filesReady: true });
    expect(resources.accessKey("estudio-sur")).toBe(value(variables, "OVANTE_KEY", "preview"));
    expect(resources.held("estudio-sur")?.accessKey).not.toContain(value(variables, "OVANTE_KEY", "production"));
  });

  it("gives a product that sends mail the studio's Resend key and sender, again at each publication, and none when Resend is not connected", async () => {
    const { resources, env } = setup();
    await resources.provision("estudio-sur", { database: true, files: false, mail: true }, "nextjs", NOW);
    await resources.provision("estudio-sur", { database: true, files: false, mail: true }, "nextjs", NOW);
    for (const variables of env) {
      expect([value(variables, "RESEND_API_KEY", "production"), value(variables, "RESEND_API_KEY", "preview")]).toEqual(["re_synthetic", "re_synthetic"]);
      expect(value(variables, "MAIL_FROM", "production")).toBe("pedidos@estudio.example");
    }
    expect(env).toHaveLength(2);

    const without = setup({ mail: false });
    await without.resources.provision("estudio-sur", { database: true, files: false, mail: true }, "nextjs", NOW);
    expect(value(without.env[0]!, "RESEND_API_KEY", "production")).toBeUndefined();
  });

  it("gives the studio's Google app only to a product that asks for it, and none when it is not connected", async () => {
    const { resources, env } = setup({ google: true });
    await resources.provision("estudio-sur", { database: true, files: false, google: true }, "nextjs", NOW);
    await resources.provision("estudio-norte", { database: true, files: false }, "nextjs", NOW);
    for (const target of ["production", "preview"] as const) {
      expect([value(env[0]!, "GOOGLE_CLIENT_ID", target), value(env[0]!, "GOOGLE_CLIENT_SECRET", target), value(env[0]!, "GOOGLE_REDIRECT_URI", target)]).toEqual(["synthetic.apps.googleusercontent.com", "synthetic-secret", "https://ovante.com.ar/api/productos/google"]);
    }
    expect(value(env[1]!, "GOOGLE_CLIENT_SECRET", "production")).toBeUndefined();

    const without = setup();
    await without.resources.provision("estudio-sur", { database: true, files: false, google: true }, "nextjs", NOW);
    expect(value(without.env[0]!, "GOOGLE_CLIENT_ID", "production")).toBeUndefined();
  });

  it("creates nothing twice and never changes a secret the product already runs with", async () => {
    const { resources, env, calls } = setup();
    await resources.provision("estudio-sur", { database: true, files: true }, undefined, NOW);
    await resources.provision("estudio-sur", { database: true, files: true }, undefined, NOW);
    expect(calls.filter((call) => call.startsWith("key") || call.startsWith("neon project"))).toEqual(["neon project estudio-sur", "key 1"]);
    expect(env[1]!.map((variable) => variable.key).filter((key, index, keys) => keys.indexOf(key) === index)).toEqual(["DATABASE_URL", "DATABASE_URL_UNPOOLED"]);
  });

  it("replaces a bucket key whose secret never reached Vercel", async () => {
    const { resources, env, calls } = setup({ envFails: 1 });
    await expect(resources.provision("estudio-sur", { database: false, files: true }, undefined, NOW)).rejects.toThrow("vercel down");
    await resources.provision("estudio-sur", { database: false, files: true }, undefined, NOW);
    expect(calls).toEqual(["bucket estudio-sur", "key 1", "bucket estudio-sur", "revoke key-1", "key 2"]);
    expect(value(env[0]!, "S3_ACCESS_KEY_ID", "production")).toBe("key-2");
    expect(value(env[0]!, "APP_SECRET", "production")).toBeDefined();
  });

  it("does nothing for a product that asks for nothing and says which account is missing", async () => {
    const quiet = setup();
    await quiet.resources.provision("estudio-sur", { database: false, files: false }, undefined, NOW);
    expect(quiet.projects).toEqual([]);
    await expect(setup({ neon: false }).resources.provision("a", { database: true, files: false }, undefined, NOW)).rejects.toThrow(ResourceError);
    await expect(setup({ r2: false }).resources.provision("a", { database: false, files: true }, undefined, NOW)).rejects.toThrow(/Cloudflare R2/);
  });
});

describe("taking a product's resources down", () => {
  it("deletes its database, its key, its files and its bucket, and forgets the product", async () => {
    const { resources, calls } = setup();
    await resources.provision("estudio-sur", { database: true, files: true }, undefined, NOW);
    calls.length = 0;
    await resources.release("estudio-sur", NOW);
    expect(calls).toEqual(["delete project proj-1", "revoke key-1", "empty bucket estudio-sur", "delete bucket estudio-sur"]);
    expect(resources.held("estudio-sur")).toBeUndefined();
    await expect(resources.release("estudio-sur", NOW)).resolves.toBeUndefined();
  });

  it("says what a product is using of the parts it has, and nothing for one that holds none", async () => {
    const { resources } = setup();
    expect(await resources.usage("estudio-sur")).toEqual({});
    await resources.provision("estudio-sur", { database: true, files: false }, undefined, NOW);
    expect(await resources.usage("estudio-sur")).toEqual({ database: { computeSeconds: 3600, storageBytes: 1000, transferBytes: 10 } });
    await resources.provision("estudio-sur", { database: true, files: true }, undefined, NOW);
    expect(await resources.usage("estudio-sur")).toMatchObject({ files: { objects: 6, bytes: 2000 } });
  });

  it("keeps a bucket it could not finish emptying on record and says what is left", async () => {
    const { resources } = setup({ bucketFull: true });
    await resources.provision("estudio-sur", { database: true, files: true }, undefined, NOW);
    await expect(resources.release("estudio-sur", NOW)).rejects.toThrow(/todavía tiene archivos/);
    expect(resources.held("estudio-sur")).toMatchObject({ bucket: "estudio-sur", filesReady: false });
    expect(resources.held("estudio-sur")?.neonProject).toBeUndefined();
  });
});

describe("what a product's repository asks for", () => {
  it("reads the resources and the framework, and refuses a file it cannot read", () => {
    const work = mkdtempSync(join(tmpdir(), "product-needs-"));
    expect(readNeeds(work)).toEqual({ database: false, files: false });
    expect(frameworkOf(work)).toBeUndefined();
    writeFileSync(join(work, "ovante.json"), JSON.stringify({ resources: ["database"] }));
    writeFileSync(join(work, "package.json"), JSON.stringify({ dependencies: { next: "16.4.5", payload: "3.0.0" } }));
    expect(readNeeds(work)).toEqual({ database: true, files: false, mail: false, google: false });
    expect(frameworkOf(work)).toBe("nextjs");
    writeFileSync(join(work, "ovante.json"), JSON.stringify({ resources: ["cache"] }));
    expect(() => readNeeds(work)).toThrow(ResourceError);
  });
});
