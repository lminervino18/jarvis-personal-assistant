import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { TokenCipher } from "../crypto/token-cipher.js";
import { registerSpendRoutes, readElevenLabsPlan, type ElevenLabsPlan } from "./spend-routes.js";
import { SpendSecret, readVultr, type VultrReading } from "./vultr.js";
import { parseCredentials, readCloudflare, r2StorageUsd, type CloudflareReading } from "./cloudflare.js";
import { cutproCredits, githubPlan, vercelPlan, type WatchedReaders } from "./watched.js";
import { SpendStore, groqCostUsd, monthKey } from "./spend-store.js";

const TZ = "America/Argentina/Buenos_Aires";

const KEY = "k".repeat(32);

function setup(options: { cloudflare?: (credentials: { accountId: string; token: string }) => Promise<CloudflareReading>; watchers?: WatchedReaders; owner?: boolean; plan?: () => Promise<ElevenLabsPlan | undefined>; vultr?: (key: string) => Promise<VultrReading> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "spend-"));
  let date = new Date("2026-12-21T15:00:00Z");
  const store = new SpendStore(join(dir, "spend.json"), TZ, () => date);
  const cloudflareKey = new SpendSecret(join(dir, "cloudflare.key"), new TokenCipher(randomBytes(32)), "spend:cloudflare");
  const vultrKey = new SpendSecret(join(dir, "vultr.key"), new TokenCipher(randomBytes(32)));
  const app = Fastify();
  registerSpendRoutes(app, { requireOwner: () => options.owner ?? true } as never, {
    store,
    timezone: TZ,
    now: () => date,
    vultrKey,
    cloudflareKey,
    ...(options.cloudflare ? { cloudflare: options.cloudflare } : {}),
    ...(options.watchers ? { watchers: options.watchers } : {}),
    ...(options.plan ? { elevenLabsPlan: options.plan } : {}),
    ...(options.vultr ? { vultr: options.vultr } : {}),
  });
  return { app, store, vultrKey, cloudflareKey, dir, setDate: (next: string) => (date = new Date(next)) };
}

describe("spending", () => {
  it("counts Groq audio with its 10 second minimum and prices it per hour", () => {
    const { store } = setup();
    store.recordGroqAudio(3);
    store.recordGroqAudio(60);
    expect(store.month()).toMatchObject({ groqSeconds: 70, groqRequests: 2 });
    expect(groqCostUsd(3600)).toBeCloseTo(0.04);
    expect(groqCostUsd(3600, "whisper-large-v3")).toBeCloseTo(0.111);
  });

  it("keeps the first payment date when marked twice, and a damaged file as a backup", () => {
    const { store } = setup();
    store.setPaid("server", true);
    const first = store.month().paid.server;
    store.setPaid("server", true);
    expect(store.month().paid.server).toBe(first);
    const dir = mkdtempSync(join(tmpdir(), "spend-"));
    const path = join(dir, "spend.json");
    writeFileSync(path, "{broken");
    new SpendStore(path, TZ).setPaid("groq", true);
    expect(existsSync(`${path}.bak`)).toBe(true);
  });

  it("counts audio from two writers and does not mix months", () => {
    const dir = mkdtempSync(join(tmpdir(), "spend-"));
    const path = join(dir, "spend.json");
    const server = new SpendStore(path, TZ, () => new Date("2026-12-21T15:00:00Z"));
    const worker = new SpendStore(path, TZ, () => new Date("2026-12-21T16:00:00Z"));
    const january = new SpendStore(path, TZ, () => new Date("2027-01-02T16:00:00Z"));
    server.recordGroqAudio(30);
    worker.recordGroqAudio(30);
    january.recordGroqAudio(30);
    expect(server.month()).toMatchObject({ groqSeconds: 60, groqRequests: 2 });
    expect(january.month().groqRequests).toBe(1);
  });

  it("uses the owner's month, so the evening of the 31st stays in its month", () => {
    expect(monthKey(new Date("2026-12-31T23:30:00Z"), TZ)).toBe("2026-12");
    expect(monthKey(new Date("2027-01-01T02:00:00Z"), TZ)).toBe("2026-12");
    expect(monthKey(new Date("2027-01-01T04:00:00Z"), TZ)).toBe("2027-01");
  });

  it("reads ElevenLabs by itself: active means paid, and the next invoice is the amount", async () => {
    const { app } = setup({ plan: async () => ({ tier: "starter", status: "active", nextInvoiceUsd: 6, charactersUsed: 500, characterLimit: 30000, nextPaymentAt: "2027-01-05T12:00:00Z" }) });
    const view = (await app.inject({ method: "GET", url: "/api/spend" })).json();
    expect(view.items.slice(0, 3).map((item: { service: string }) => item.service)).toEqual(["server", "elevenlabs", "groq"]);
    expect(view.items[1]).toMatchObject({ amountUsd: 6, status: "paid", source: "provider" });
    expect(view.items[1].detail).toContain("Plan starter");
    expect(view.items[1].detail).toContain("Se renueva el 5/1");
  });

  it("warns when ElevenLabs could not collect, and falls back to typing when it cannot be read", async () => {
    const behind = (await setup({ plan: async () => ({ status: "past_due", nextInvoiceUsd: 22 }) }).app.inject({ method: "GET", url: "/api/spend" })).json();
    expect(behind.items[1]).toMatchObject({ status: "unpaid", warning: expect.stringContaining("past_due") });
    const unreadable = (await setup({ plan: async () => undefined }).app.inject({ method: "GET", url: "/api/spend" })).json();
    expect(unreadable.items[1]).toMatchObject({ source: "manual", warning: expect.stringContaining("a mano") });
  });

  it("links Vultr with a pasted key, reads what it charges and when it was paid, and never gives the key back", async () => {
    const reading: VultrReading = { bill: { monthlyUsd: 24, lastPaymentAt: "2026-12-05T10:00:00Z", lastPaymentUsd: 24 } };
    const { app, dir, vultrKey } = setup({ vultr: async () => reading });
    const bad = await app.inject({ method: "POST", url: "/api/spend/vultr/key", payload: { key: "corta" } });
    expect(bad.statusCode).toBe(400);
    const linked = await app.inject({ method: "POST", url: "/api/spend/vultr/key", payload: { key: KEY } });
    const server = linked.json().items[0];
    expect(server).toMatchObject({ amountUsd: 24, status: "paid", source: "provider", link: { linked: true } });
    expect(linked.body).not.toContain(KEY);
    expect(readFileSync(join(dir, "vultr.key"), "utf8")).not.toContain(KEY);
    expect(vultrKey.get()).toBe(KEY);
    const gone = await app.inject({ method: "POST", url: "/api/spend/vultr/disconnect" });
    expect(gone.json().items[0].link.linked).toBe(false);
    expect(vultrKey.get()).toBeUndefined();
  });

  it("says Vultr is unpaid when its last payment was in an earlier month, and refuses a rejected key", async () => {
    const old: VultrReading = { bill: { monthlyUsd: 24, lastPaymentAt: "2026-11-05T10:00:00Z" } };
    const { app } = setup({ vultr: async () => old });
    await app.inject({ method: "POST", url: "/api/spend/vultr/key", payload: { key: KEY } });
    const view = (await app.inject({ method: "GET", url: "/api/spend" })).json();
    expect(view.items[0]).toMatchObject({ status: "unpaid" });
    expect(view).toMatchObject({ totalUsd: 24, paidUsd: 0, missingUsd: 24 });
    const rejected = setup({ vultr: async () => ({ trouble: "key" }) });
    expect((await rejected.app.inject({ method: "POST", url: "/api/spend/vultr/key", payload: { key: KEY } })).statusCode).toBe(400);
    expect(rejected.vultrKey.get()).toBeUndefined();
  });

  it("lets a typed amount win over what the provider reads, and Quitar goes back to it", async () => {
    const { app } = setup({ vultr: async () => ({ bill: { monthlyUsd: 24 } }), plan: async () => ({ status: "active", nextInvoiceUsd: 6 }) });
    await app.inject({ method: "POST", url: "/api/spend/vultr/key", payload: { key: KEY } });
    const typed = (await app.inject({ method: "POST", url: "/api/spend/server/amount", payload: { amountUsd: 30 } })).json();
    expect(typed.items[0]).toMatchObject({ amountUsd: 30, source: "manual" });
    const back = (await app.inject({ method: "POST", url: "/api/spend/server/amount", payload: { amountUsd: null } })).json();
    expect(back.items[0]).toMatchObject({ amountUsd: 24, source: "provider" });
  });

  it("answers 401 without the owner and 503 when keys cannot be stored", async () => {
    expect((await setup({ owner: false }).app.inject({ method: "POST", url: "/api/spend/vultr/key", payload: { key: KEY } })).statusCode).toBe(401);
    const app = Fastify();
    registerSpendRoutes(app, { requireOwner: () => true } as never, { store: new SpendStore(join(mkdtempSync(join(tmpdir(), "spend-")), "s.json"), TZ), timezone: TZ });
    expect((await app.inject({ method: "POST", url: "/api/spend/vultr/key", payload: { key: KEY } })).statusCode).toBe(503);
    expect((await app.inject({ method: "GET", url: "/api/spend" })).json().items[0].link).toBeUndefined();
  });

  it("lists the free services at USD 0, reads their plans, and counts one once the owner types what it costs", async () => {
    const { app } = setup({ watchers: { vercel: async () => ({ detail: ["Plan hobby"] }), github: async () => ({ detail: ["Plan pro"], costing: true }) } });
    const view = (await app.inject({ method: "GET", url: "/api/spend" })).json();
    const byId = Object.fromEntries(view.items.map((item: { service: string }) => [item.service, item]));
    expect(Object.keys(byId)).toEqual(expect.arrayContaining(["github", "vercel", "cutpro", "openai", "cloudflare", "backups", "database", "apple", "domain"]));
    expect(byId.vercel).toMatchObject({ watched: true, amountUsd: 0, status: "free", detail: ["Plan hobby"] });
    expect(byId.github).toMatchObject({ status: "unpaid", warning: expect.stringContaining("es de pago") });
    expect(view.withoutAmount).toEqual(["server", "elevenlabs"]);
    const typed = (await app.inject({ method: "POST", url: "/api/spend/github/amount", payload: { amountUsd: 4 } })).json();
    expect(typed.totalUsd).toBe(4);
    expect(typed.items.find((item: { service: string }) => item.service === "github").warning).toBeUndefined();
    const paid = (await app.inject({ method: "POST", url: "/api/spend/github/paid", payload: { paid: true } })).json();
    expect(paid).toMatchObject({ paidUsd: 4, missingUsd: 0 });
    expect((await app.inject({ method: "POST", url: "/api/spend/nada/paid", payload: { paid: true } })).statusCode).toBe(400);
  });

  it("reads the GitHub and Vercel plans and the cut.pro credits with each one's own credential", async () => {
    const seen: string[] = [];
    const request = (async (url: string, init: RequestInit) => {
      seen.push(`${url} ${JSON.stringify(init.headers)}`);
      const body = url.includes("github") ? { plan: { name: "free" } } : url.includes("vercel") ? { user: { billing: { plan: "pro" } } } : { balance: "12", unlimited: false };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await githubPlan("t1", request)).toEqual({ detail: ["Plan free"], costing: false });
    expect(await vercelPlan("t2", request)).toEqual({ detail: ["Plan pro"], costing: true });
    expect(await cutproCredits("k3", request)).toEqual({ detail: ["12 créditos"] });
    expect(seen[0]).toContain("Bearer t1");
    expect(seen[2]).toContain("k3");
    expect(await githubPlan("t", (async () => new Response("no", { status: 401 })) as unknown as typeof fetch)).toBeUndefined();
  });

  it("links Cloudflare with an account id and a token, never giving the token back", async () => {
    const ACCOUNT = "a".repeat(32);
    const { app, cloudflareKey, dir } = setup({ cloudflare: async () => ({ usage: { bytes: 1024 ** 3, objects: 30, estimatedUsd: 0 } }) });
    expect((await app.inject({ method: "POST", url: "/api/spend/cloudflare/key", payload: { accountId: "corto", token: KEY } })).statusCode).toBe(400);
    const linked = await app.inject({ method: "POST", url: "/api/spend/cloudflare/key", payload: { accountId: ACCOUNT, token: KEY } });
    expect(linked.statusCode).toBe(200);
    expect(linked.body).not.toContain(KEY);
    expect(readFileSync(join(dir, "cloudflare.key"), "utf8")).not.toContain(KEY);
    expect(JSON.parse(cloudflareKey.get() ?? "{}")).toEqual({ accountId: ACCOUNT, token: KEY });
    expect(linked.json().items.find((item: { service: string }) => item.service === "backups").link).toEqual({ provider: "cloudflare", linked: true });
    const gone = await app.inject({ method: "POST", url: "/api/spend/cloudflare/disconnect" });
    expect(gone.json().items.find((item: { service: string }) => item.service === "backups").link.linked).toBe(false);
    const rejected = setup({ cloudflare: async () => ({ trouble: "key" }) });
    expect((await rejected.app.inject({ method: "POST", url: "/api/spend/cloudflare/key", payload: { accountId: ACCOUNT, token: KEY } })).statusCode).toBe(400);
    expect(rejected.cloudflareKey.get()).toBeUndefined();
  });

  it("estimates R2 storage cost: free up to 10 GB, then USD 0.015 per GB", () => {
    expect(r2StorageUsd(5 * 1024 ** 3)).toBe(0);
    expect(r2StorageUsd(110 * 1024 ** 3)).toBe(1.5);
  });

  it("charges the backups card only when the storage goes past the free part", async () => {
    const big = setup({ watchers: { backups: async () => ({ detail: ["12,0 GB guardados de 10 GB gratis"], estimatedUsd: 0.03 }) } });
    const item = (await big.app.inject({ method: "GET", url: "/api/spend" })).json().items.find((entry: { service: string }) => entry.service === "backups");
    expect(item).toMatchObject({ amountUsd: 0.03, status: "later", source: "provider" });
    const small = setup({ watchers: { backups: async () => ({ detail: [], estimatedUsd: 0 }) } });
    expect((await small.app.inject({ method: "GET", url: "/api/spend" })).json().items.find((entry: { service: string }) => entry.service === "backups")).toMatchObject({ amountUsd: 0, status: "free" });
  });

  it("reads the backups bucket and its size from Cloudflare with the token in the header only", async () => {
    const seen: string[] = [];
    const request = (async (url: string, init: RequestInit) => {
      seen.push(`${url} ${JSON.stringify(init.headers)}`);
      if (url.includes("/r2/buckets")) return new Response(JSON.stringify({ result: { buckets: [{ name: "jarvis-backups" }] } }), { status: 200 });
      return new Response(JSON.stringify({ data: { viewer: { accounts: [{ r2StorageAdaptiveGroups: [{ max: { payloadSize: 2 * 1024 ** 3, metadataSize: 0, objectCount: 120 } }] }] } } }), { status: 200 });
    }) as unknown as typeof fetch;
    const reading = await readCloudflare({ accountId: "a".repeat(32), token: KEY }, request);
    expect(reading).toEqual({ usage: { bytes: 2 * 1024 ** 3, objects: 120, estimatedUsd: 0 } });
    expect(seen.every((line) => line.includes(`Bearer ${KEY}`))).toBe(true);
    expect(await readCloudflare({ accountId: "a".repeat(32), token: KEY }, (async () => new Response("no", { status: 403 })) as unknown as typeof fetch)).toEqual({ trouble: "key" });
    const noAnalytics = (async (url: string) => (url.includes("/r2/buckets") ? new Response(JSON.stringify({ result: { buckets: [{ name: "jarvis-backups" }] } }), { status: 200 }) : new Response("no", { status: 403 }))) as unknown as typeof fetch;
    expect(await readCloudflare({ accountId: "a".repeat(32), token: KEY }, noAnalytics)).toEqual({ usage: { unreadable: "permission" } });
    const buckets = (bucket: string[], graphql: Response) => (async (url: string) => (url.includes("/r2/buckets") ? new Response(JSON.stringify({ result: { buckets: bucket.map((name) => ({ name })) } }), { status: 200 }) : graphql)) as unknown as typeof fetch;
    const credentials = { accountId: "a".repeat(32), token: KEY };
    expect(await readCloudflare(credentials, buckets(["otro"], new Response("{}")))).toEqual({ trouble: "bucket" });
    expect(await readCloudflare(credentials, buckets(["jarvis-backups"], new Response("x", { status: 500 })))).toEqual({ usage: { unreadable: "failed" } });
    expect(await readCloudflare(credentials, buckets(["jarvis-backups"], new Response(JSON.stringify({ data: null, errors: [{ message: "not authorized for that account" }] }))))).toEqual({ usage: { unreadable: "permission" } });
    expect(await readCloudflare(credentials, buckets(["jarvis-backups"], new Response(JSON.stringify({ data: { viewer: { accounts: [{ r2StorageAdaptiveGroups: [] }] } } }))))).toEqual({ usage: { unreadable: "empty" } });
    expect(parseCredentials("{roto")).toBeUndefined();
    expect(parseCredentials(undefined)).toBeUndefined();
  });

  it("keeps Groq as charged later and lets a typed server amount and a manual mark work without a key", async () => {
    const { app, setDate } = setup();
    await app.inject({ method: "POST", url: "/api/spend/server/amount", payload: { amountUsd: 24 } });
    const view = (await app.inject({ method: "POST", url: "/api/spend/server/paid", payload: { paid: true } })).json();
    expect(view.items[2]).toMatchObject({ service: "groq", status: "later" });
    expect(view).toMatchObject({ month: "2026-12", paidUsd: 24, missingUsd: 0 });
    setDate("2027-01-05T12:00:00Z");
    expect((await app.inject({ method: "GET", url: "/api/spend" })).json().items[0].status).toBe("unpaid");
  });

  it("refuses non-owners and a typed amount for Groq", async () => {
    expect((await setup({ owner: false }).app.inject({ method: "GET", url: "/api/spend" })).statusCode).toBe(401);
    const { app } = setup();
    expect((await app.inject({ method: "POST", url: "/api/spend/groq/amount", payload: { amountUsd: 5 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/spend/server/paid", payload: { paid: "yes" } })).statusCode).toBe(400);
  });

  it("reads Vultr's account and the cost of its servers, keeping the key in the header", async () => {
    const seen: string[] = [];
    const request = (async (url: string, init: RequestInit) => {
      seen.push(JSON.stringify(init.headers));
      const body = url.includes("/account")
        ? { account: { last_payment_date: "2026-12-05T10:00:00+00:00", last_payment_amount: -24 } }
        : url.includes("/instances")
          ? { instances: [{ plan: "vhp-2c-4gb" }] }
          : { plans: [{ id: "vhp-2c-4gb", monthly_cost: 24 }] };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await readVultr(KEY, request)).toEqual({ bill: { monthlyUsd: 24, lastPaymentAt: "2026-12-05T10:00:00.000Z", lastPaymentUsd: 24 } });
    expect(seen.every((headers) => headers.includes(`Bearer ${KEY}`))).toBe(true);
    expect(await readVultr(KEY, (async () => new Response("no", { status: 401 })) as unknown as typeof fetch)).toEqual({ trouble: "key" });
  });

  it("reads the ElevenLabs subscription with the key as a header and nothing else", async () => {
    const seen: RequestInit[] = [];
    const request = (async (_url: string, init: RequestInit) => {
      seen.push(init);
      return new Response(JSON.stringify({ tier: "creator", status: "active", character_count: 10, character_limit: 100, next_invoice: { amount_due_cents: 2200 } }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await readElevenLabsPlan("k", request)).toMatchObject({ tier: "creator", nextInvoiceUsd: 22, charactersUsed: 10 });
    expect(JSON.stringify(seen[0]?.headers)).toContain("xi-api-key");
    expect(await readElevenLabsPlan("k", (async () => new Response("no", { status: 401 })) as unknown as typeof fetch)).toBeUndefined();
  });
});
