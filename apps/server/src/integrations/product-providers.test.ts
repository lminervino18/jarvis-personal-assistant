import { createHash, randomBytes } from "node:crypto";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { TokenCipher } from "../crypto/token-cipher.js";
import { openMigratedDatabase } from "../db/database.js";
import { createProductProviders } from "./product-providers.js";
import { ServiceAccountStore } from "./service-accounts.js";

const NEON_KEY = "napi_synthetic_organization_key";
const R2 = { accountId: "0123456789abcdef0123456789abcdef", token: "cfat_synthetic_account_token_value" };
const NEON = "https://console.neon.tech/api/v2";
const CLOUDFLARE = `https://api.cloudflare.com/client/v4/accounts/${R2.accountId}`;

interface Call {
  method: string;
  url: string;
  key: string;
  body?: unknown;
}

function fakeProviders(answers: Record<string, () => Response> = {}) {
  const calls: Call[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url, key: String((init?.headers as Record<string, string> | undefined)?.authorization), ...(init?.body ? { body: init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : (JSON.parse(String(init.body)) as unknown) } : {}) });
    const answer = answers[`${method} ${url}`];
    if (answer) return answer();
    if (url === `${NEON}/auth`) return json({ account_id: "org-ovante-1", auth_method: "api_key_org" });
    if (url === `${NEON}/projects` && method === "POST") return json({ project: { id: "proj-1", name: "estudio-sur" }, branch: { id: "br-main", name: "main" }, roles: [{ name: "neondb_owner" }], databases: [{ name: "neondb" }] }, 201);
    if (url.startsWith(`${NEON}/projects?search=`)) return json({ projects: [{ id: "proj-9", name: "estudio-sur-viejo" }, { id: "proj-1", name: "estudio-sur" }] });
    if (url === `${NEON}/projects/proj-1/branches` && method === "GET") return json({ branches: [{ id: "br-main", name: "main", default: true }] });
    if (url === `${NEON}/projects/proj-1/branches` && method === "POST") return json({ branch: { id: "br-review", name: "revision" } }, 201);
    if (url.startsWith(`${NEON}/projects/proj-1/connection_uri`)) return json({ uri: "postgresql://neondb_owner:synthetic@ep-pooler.example/neondb" });
    if (url === `${CLOUDFLARE}/tokens/verify`) return json({ result: { status: "active" } });
    if (url.startsWith(`${CLOUDFLARE}/r2/buckets`) && method === "GET") return json({ result: { buckets: [] } });
    if (url === `${CLOUDFLARE}/r2/buckets` && method === "POST") return json({ result: { name: "estudio-sur" } });
    if (url === `${CLOUDFLARE}/tokens/permission_groups`) return json({ result: [{ id: "group-read", name: "Workers R2 Storage Bucket Item Read" }, { id: "group-write", name: "Workers R2 Storage Bucket Item Write" }] });
    if (url === `${CLOUDFLARE}/tokens` && method === "POST") return json({ result: { id: "token-id-1", value: "synthetic-token-value" } });
    return json({}, 404);
  }) as typeof fetch;
  return { fetchFn, calls, json };
}

function setup(answers?: Record<string, () => Response>) {
  const db = openMigratedDatabase(":memory:");
  const fake = fakeProviders(answers);
  const accounts = new ServiceAccountStore(db, new TokenCipher(randomBytes(32)));
  const providers = createProductProviders(accounts, fake.fetchFn);
  const app = Fastify();
  providers.registerRoutes(app, { requireOwner: () => true });
  return { ...fake, db, accounts, providers, app };
}

describe("the studio's Neon and R2 accounts", () => {
  it("keeps an organization key of Neon encrypted and never answers it back", async () => {
    const { app, db, providers } = setup();
    const response = await app.inject({ method: "POST", url: "/api/product-providers/neon", payload: { key: NEON_KEY } });
    expect(response.json()).toEqual({ available: true, neon: "org-ovante-1", r2: null, resend: null, google: null });
    expect(response.body).not.toContain(NEON_KEY);
    expect(JSON.stringify(db.prepare("SELECT * FROM service_accounts").all())).not.toContain(NEON_KEY);
    expect(providers.neonKey()).toBe(NEON_KEY);
  });

  it("refuses a personal key of Neon, whose projects would land outside the organization", async () => {
    const { app, json, accounts } = setup({ [`GET ${NEON}/auth`]: () => json({ account_id: "user-1", auth_method: "api_key_user" }) });
    const response = await app.inject({ method: "POST", url: "/api/product-providers/neon", payload: { key: NEON_KEY } });
    expect(response.statusCode).toBe(400);
    expect(accounts.get("neon")).toBeUndefined();
  });

  it("keeps the Cloudflare key only when it is alive and R2 answers, and forgets it on disconnect", async () => {
    const { app, providers, calls } = setup();
    const connected = await app.inject({ method: "POST", url: "/api/product-providers/r2", payload: R2 });
    expect(connected.json()).toEqual({ available: true, neon: null, r2: R2.accountId, resend: null, google: null });
    expect(providers.r2Account()).toEqual(R2);
    expect(calls.map((call) => call.url)).toEqual([`${CLOUDFLARE}/tokens/verify`, `${CLOUDFLARE}/r2/buckets?per_page=1`]);
    const gone = await app.inject({ method: "POST", url: "/api/product-providers/r2/disconnect" });
    expect(gone.json()).toEqual({ available: true, neon: null, r2: null, resend: null, google: null });
    expect(providers.r2Account()).toBeUndefined();
  });

  it("keeps the Resend key once a mail to Resend's sink is accepted from the sender, and refuses one that is not", async () => {
    const send = "POST https://api.resend.com/emails";
    const { app, providers, calls, json } = setup({ [send]: () => json({ id: "mail-1" }) });
    const body = { key: "synthetic-resend-key-for-tests", from: "pedidos@estudio.example" };
    const connected = await app.inject({ method: "POST", url: "/api/product-providers/resend", payload: body });
    expect(connected.json()).toEqual({ available: true, neon: null, r2: null, resend: "pedidos@estudio.example", google: null });
    expect(connected.body).not.toContain(body.key);
    expect(calls[0]).toMatchObject({ url: "https://api.resend.com/emails", body: { from: body.from, to: "delivered@resend.dev" } });
    expect(providers.mail()).toEqual({ apiKey: body.key, from: body.from });

    const refusing = setup({ [send]: () => json({ message: "domain is not verified" }, 403) });
    expect((await refusing.app.inject({ method: "POST", url: "/api/product-providers/resend", payload: body })).statusCode).toBe(400);
    expect(refusing.providers.mail()).toBeUndefined();
  });

  it("keeps the Google app once Google knows it, and tells a wrong one from Google being down", async () => {
    const exchange = "POST https://oauth2.googleapis.com/token";
    const body = { clientId: "123-synthetic.apps.googleusercontent.com", secret: "synthetic-google-secret-for-tests" };
    const ask = (answer: () => Response) => {
      const made = setup({ [exchange]: answer });
      return made.app.inject({ method: "POST", url: "/api/product-providers/google-client", payload: body }).then((response) => ({ response, kept: made.providers.googleClient() }));
    };
    const json = (error: string, status: number) => () => new Response(JSON.stringify({ error }), { status });
    const known = await ask(json("invalid_grant", 400));
    expect(known.response.json()).toMatchObject({ google: body.clientId });
    expect(known.response.body).not.toContain(body.secret);
    expect(known.kept).toEqual({ clientId: body.clientId, secret: body.secret });
    for (const [answer, code] of [[json("invalid_client", 401), 400], [json("internal", 503), 502]] as const) {
      const refused = await ask(answer);
      expect(refused.response.statusCode).toBe(code);
      expect(refused.kept).toBeUndefined();
    }
  });

  it("says the key is wrong when Cloudflare refuses it and that the provider is down when it fails", async () => {
    const refused = setup({ [`GET ${CLOUDFLARE}/tokens/verify`]: () => new Response("{}", { status: 401 }) });
    expect((await refused.app.inject({ method: "POST", url: "/api/product-providers/r2", payload: R2 })).statusCode).toBe(400);
    const down = setup({ [`GET ${CLOUDFLARE}/tokens/verify`]: () => new Response("{}", { status: 503 }) });
    expect((await down.app.inject({ method: "POST", url: "/api/product-providers/r2", payload: R2 })).statusCode).toBe(502);
    expect((await down.app.inject({ method: "POST", url: "/api/product-providers/r2", payload: { accountId: "no", token: R2.token } })).statusCode).toBe(400);
  });
});

describe("a product's database and bucket", () => {
  it("finds a product's Neon project by its exact name, makes it in São Paulo when missing and gives each branch its address", async () => {
    const { providers, calls, json } = setup({ [`GET ${NEON}/projects?search=nuevo&limit=100`]: () => json({ projects: [] }) });
    expect(await providers.neon.ensureProject(NEON_KEY, "estudio-sur")).toBe("proj-1");
    expect(await providers.neon.ensureProject(NEON_KEY, "nuevo")).toBe("proj-1");
    expect(calls.at(-1)?.body).toEqual({ project: { name: "nuevo", region_id: "aws-sa-east-1", pg_version: 17 } });
    expect(await providers.neon.defaultBranch(NEON_KEY, "proj-1")).toBe("br-main");
    expect(await providers.neon.ensureBranch(NEON_KEY, "proj-1", "main")).toBe("br-main");
    expect(await providers.neon.ensureBranch(NEON_KEY, "proj-1", "revision")).toBe("br-review");
    expect(await providers.neon.connectionUri(NEON_KEY, "proj-1", "br-review", true)).toContain("postgresql://");
    expect(calls.at(-1)?.url).toContain("branch_id=br-review&role_name=neondb_owner&database_name=neondb&pooled=true");
  });

  it("waits and asks again while Neon is still busy making the project", async () => {
    let busy = 2;
    const { providers, json } = setup({ [`POST ${NEON}/projects/proj-1/branches`]: () => (busy-- > 0 ? json({}, 423) : json({ branch: { id: "br-review", name: "revision" } }, 201)) });
    expect(await providers.neon.ensureBranch(NEON_KEY, "proj-1", "revision")).toBe("br-review");
  });

  it("makes a key that opens one bucket only, with the S3 secret Cloudflare derives from it", async () => {
    const { providers, calls } = setup();
    await providers.r2.ensureBucket(R2, "estudio-sur");
    const key = await providers.r2.createBucketKey(R2, "estudio-sur", "estudio-sur");
    expect(key).toEqual({ id: "token-id-1", accessKeyId: "token-id-1", secretAccessKey: createHash("sha256").update("synthetic-token-value").digest("hex") });
    expect(calls.at(-1)?.body).toEqual({
      name: "estudio-sur",
      policies: [{ effect: "allow", resources: { [`com.cloudflare.edge.r2.bucket.${R2.accountId}_default_estudio-sur`]: "*" }, permission_groups: [{ id: "group-write" }] }],
    });
  });

  it("deletes every object of a bucket, a page at a time, and takes a bucket already gone as empty", async () => {
    const objects = `${CLOUDFLARE}/r2/buckets/estudio-sur/objects`;
    const pages = [[{ key: "produccion/foto 1.jpg" }, { key: "revision/plano.png" }], [{ key: "produccion/ultima.jpg" }], []];
    const { providers, calls, json } = setup({ [`GET ${objects}?per_page=50`]: () => json({ result: pages.shift() ?? [] }), [`DELETE ${objects}/revision%2Fplano.png`]: () => json({}, 404), [`GET ${CLOUDFLARE}/r2/buckets/ya-borrado/objects?per_page=50`]: () => json({}, 404) });
    await providers.r2.emptyBucket(R2, "estudio-sur");
    expect(calls.filter((call) => call.method === "DELETE").map((call) => call.url.slice(objects.length))).toEqual(["/produccion%2Ffoto%201.jpg", "/revision%2Fplano.png", "/produccion%2Fultima.jpg"]);
    expect(calls.filter((call) => call.method === "GET")).toHaveLength(3);
    await expect(providers.r2.emptyBucket(R2, "ya-borrado")).resolves.toBeUndefined();
  });

  it("reads what a project's database and a bucket are using", async () => {
    const { providers, json } = setup({
      [`GET ${NEON}/projects/proj-1`]: () => json({ project: { id: "proj-1", name: "estudio-sur", compute_time_seconds: 5400, synthetic_storage_size: 31_000_000, data_transfer_bytes: 2048, consumption_period_start: "2026-12-01T00:00:00Z" } }),
      [`GET ${NEON}/projects/proj-nuevo`]: () => json({ project: { id: "proj-nuevo", name: "nuevo", synthetic_storage_size: 0 } }),
      [`GET ${NEON}/projects/proj-nuevo/branches`]: () => json({ branches: [{ id: "br-main", name: "main", default: true, logical_size: 30_000_000 }, { id: "br-review", name: "revision", logical_size: 29_000_000 }] }),
      [`GET ${CLOUDFLARE}/r2/buckets/estudio-sur/usage`]: () => json({ result: { objectCount: "24", payloadSize: "461340", metadataSize: "696" } }),
    });
    expect(await providers.neon.usage(NEON_KEY, "proj-1")).toEqual({ computeSeconds: 5400, storageBytes: 31_000_000, transferBytes: 2048, since: "2026-12-01T00:00:00Z" });
    expect(await providers.neon.usage(NEON_KEY, "proj-nuevo")).toEqual({ computeSeconds: 0, storageBytes: 59_000_000, transferBytes: 0 });
    expect(await providers.r2.usage(R2, "estudio-sur")).toEqual({ objects: 24, bytes: 462036 });
  });

  it("takes a bucket that already exists and a project already deleted as done", async () => {
    const { providers, json } = setup({ [`POST ${CLOUDFLARE}/r2/buckets`]: () => json({}, 409) });
    await expect(providers.r2.ensureBucket(R2, "estudio-sur")).resolves.toBeUndefined();
    await expect(providers.neon.deleteProject(NEON_KEY, "proj-gone")).resolves.toBeUndefined();
    await expect(providers.r2.revokeKey(R2, "token-gone")).resolves.toBeUndefined();
  });
});
