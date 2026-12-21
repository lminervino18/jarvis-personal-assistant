import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerSpendRoutes, readElevenLabsPlan } from "./spend-routes.js";
import { SpendStore, groqCostUsd, monthKey } from "./spend-store.js";

const TZ = "America/Argentina/Buenos_Aires";

function setup(owner = true, plan?: () => Promise<undefined | Awaited<ReturnType<typeof readElevenLabsPlan>>>) {
  const dir = mkdtempSync(join(tmpdir(), "spend-"));
  let date = new Date("2026-12-21T15:00:00Z");
  const store = new SpendStore(join(dir, "spend.json"), TZ, () => date);
  const app = Fastify();
  registerSpendRoutes(app, { requireOwner: () => owner } as never, { store, monthKey: () => monthKey(date, TZ), ...(plan ? { elevenLabsPlan: plan } : {}) });
  return { app, store, setDate: (next: string) => (date = new Date(next)) };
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

  it("lists the three services, totals what is paid and what is missing, and starts each month unpaid", async () => {
    const { app, setDate } = setup(true, async () => ({ tier: "starter", nextInvoiceUsd: 6, charactersUsed: 500, characterLimit: 30000 }));
    await app.inject({ method: "POST", url: "/api/spend/server/amount", payload: { amountUsd: 24 } });
    const paid = await app.inject({ method: "POST", url: "/api/spend/server/paid", payload: { paid: true } });
    const view = paid.json();
    expect(view.items.map((item: { service: string }) => item.service)).toEqual(["server", "elevenlabs", "groq"]);
    expect(view).toMatchObject({ month: "2026-12", totalUsd: 30, paidUsd: 24, missingUsd: 6, withoutAmount: [] });
    expect(view.items[1].detail).toContain("Plan starter");
    setDate("2027-01-05T12:00:00Z");
    const next = (await app.inject({ method: "GET", url: "/api/spend" })).json();
    expect(next).toMatchObject({ month: "2027-01", paidUsd: 0, missingUsd: 30 });
  });

  it("warns when ElevenLabs could not collect its payment and says which amounts are unknown", async () => {
    const { app } = setup(true, async () => ({ status: "past_due" }));
    const view = (await app.inject({ method: "GET", url: "/api/spend" })).json();
    expect(view.items[1].warning).toContain("past_due");
    expect(view.withoutAmount).toEqual(["server", "elevenlabs"]);
  });

  it("refuses non-owners and a typed amount for Groq", async () => {
    expect((await setup(false).app.inject({ method: "GET", url: "/api/spend" })).statusCode).toBe(401);
    const { app } = setup();
    expect((await app.inject({ method: "POST", url: "/api/spend/groq/amount", payload: { amountUsd: 5 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/spend/server/paid", payload: { paid: "yes" } })).statusCode).toBe(400);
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
