import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArcaInputError, createArcaClient, type ExportIssueOutcome, type WsfexVoucherInfo } from "facturas";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Card } from "@jarvis/contracts";
import { openMigratedDatabase, type Db } from "../db/database.js";
import { toolsByName } from "../tools/index.js";
import { runTool } from "../tools/runner.js";
import type { AnyToolDefinition, ToolContext, ToolServices } from "../tools/types.js";
import { SqliteArcaStore } from "./arca-store.js";
import { createInvoicing } from "./arca-setup.js";
import { InvoiceDraftStore } from "./invoice-drafts.js";
import { invoiceDefinition } from "./invoice-pdf.js";
import { registerInvoiceRoutes } from "./invoice-routes.js";
import { InvoiceService, type ArcaGateway, type PrepareRequest } from "./invoice-service.js";

const NOW = new Date("2026-12-18T15:00:00Z");
const TAX_ID = "20111111112";
const CAE = "76123456789012";
const FAKE_CERTIFICATE = "-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----";
const FAKE_KEY = "-----BEGIN PRIVATE KEY-----\nZmFrZQ==\n-----END PRIVATE KEY-----";

const FULL: PrepareRequest = {
  clientName: "Socio Virtual LLC",
  clientAddress: "100 Main St, Miami, FL",
  country: "Estados Unidos",
  clientTaxId: "12-3456789",
  concept: "Servicios de desarrollo de software",
  period: "noviembre 2026",
  amount: 1500,
  paymentTerms: "Transferencia bancaria",
  language: "en",
};

/** The SDK's own offline preview, and scripted answers for everything that would reach ARCA. */
function fakeArca() {
  const sdk = createArcaClient({ taxId: TAX_ID, certificatePem: FAKE_CERTIFICATE, privateKeyPem: FAKE_KEY, environment: "test", logger: { disabled: true } });
  const issue = vi.fn<ArcaGateway["issue"]>(async (input) => authorized(input.salesPoint, 12));
  const recover = vi.fn<ArcaGateway["recover"]>(async () => {
    throw new ArcaInputError("No reservation", { code: "ARCA_INPUT_RESERVATION_NOT_FOUND" });
  });
  const lookupVoucher = vi.fn<ArcaGateway["wsfex"]["lookupVoucher"]>(async () => ({ kind: "not_found", service: "wsfex", operation: "FEXGetCMP", errors: [], observations: [], raw: {} }));
  const arca: ArcaGateway = {
    preview: (input) => sdk.preview(input),
    issue,
    recover,
    lastAuthorized: vi.fn(async () => 0),
    wsfex: {
      getExchangeRate: vi.fn(async ({ currencyId, date }) => ({ currencyId, rate: "1050.5", date: date ?? "2026-12-17" })),
      getCountries: vi.fn(async () => [
        { id: "212", description: "ESTADOS UNIDOS" },
        { id: "203", description: "BRASIL" },
      ]),
      lookupVoucher,
    },
  };
  return { arca, issue, recover, lookupVoucher };
}

function voucher(salesPoint: number, number: number) {
  return {
    salesPoint,
    voucherType: 19,
    number,
    voucherClass: "E" as const,
    requestId: 77,
    date: "2026-12-18",
    header: { exportType: 2 as const, destination: 212, receiverName: "Socio Virtual LLC", receiverAddress: "100 Main St", currencyId: "DOL", language: 2 as const },
    cae: CAE,
    caeExpiry: "2026-12-28",
    amounts: { computedTotal: 150000, sentTotal: 150000, vatAdjustment: 0 },
  };
}

const evidence = { service: "wsfex" as const, operation: "FEXAuthorize", results: {}, errors: [], observations: [] };

function authorized(salesPoint: number, number: number): ExportIssueOutcome {
  return {
    kind: "authorized",
    recoveredByMatch: false,
    service: "wsfex",
    voucher: voucher(salesPoint, number),
    authorization: { ...evidence, kind: "authorized", result: "A", resultLevel: "header", cae: CAE, voucherNumber: number },
  };
}

function indeterminate(lookup: Extract<ExportIssueOutcome, { kind: "indeterminate" }>["lookup"]): ExportIssueOutcome {
  return { kind: "indeterminate", service: "wsfex", attempted: { salesPoint: 5, voucherType: 19, number: 12 }, attempt: { ...evidence, kind: "indeterminate", reason: "transport_error" }, lookup };
}

let db: Db;
const dirs: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db = openMigratedDatabase(":memory:");
});

afterEach(() => {
  vi.useRealTimers();
  db.close();
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

function service(arca: ArcaGateway, database: Db = db) {
  return new InvoiceService({ arca, store: new SqliteArcaStore(database), drafts: new InvoiceDraftStore(database), environment: "test", taxId: TAX_ID, pointOfSale: 5, timezone: "America/Argentina/Buenos_Aires" });
}

async function previewed(invoices: InvoiceService, request: PrepareRequest = FULL) {
  const outcome = await invoices.prepare(request, NOW);
  if (outcome.kind !== "previewed") throw new Error(`expected a preview, got ${outcome.kind}: ${"message" in outcome ? outcome.message : ""}`);
  return outcome;
}

describe("invoice drafts", () => {
  it("asks only for what is missing and never assumes the amount or the period", async () => {
    const invoices = service(fakeArca().arca);
    const outcome = await invoices.prepare({ clientName: "Socio Virtual LLC", concept: "Desarrollo" }, NOW);
    expect(outcome.kind).toBe("incomplete");
    if (outcome.kind !== "incomplete") return;
    expect(outcome.missing.map((entry) => entry.field)).toEqual(["clientAddress", "country", "clientTaxId", "period", "amount", "paymentTerms"]);
    const completed = await invoices.prepare({ ...FULL, draftId: outcome.draft.id }, NOW);
    expect(completed).toMatchObject({ kind: "previewed", draft: { id: outcome.draft.id } });
  });

  it("previews the exact data with ARCA's rate of the previous business day and a stable hash", async () => {
    const { arca } = fakeArca();
    const { card, draft } = await previewed(service(arca));
    expect(arca.wsfex.getExchangeRate).toHaveBeenCalledWith({ currencyId: "DOL", date: "2026-12-17" });
    expect(card).toMatchObject({
      kind: "invoice",
      status: "previewed",
      environment: "test",
      issuerTaxId: TAX_ID,
      pointOfSale: 5,
      country: "ESTADOS UNIDOS",
      currency: "USD",
      exchangeRate: "1050.5",
      date: "2026-12-18",
      paymentDate: "2026-12-18",
      total: 150000,
      items: [{ description: "Servicios de desarrollo de software — noviembre 2026", quantity: "1", unitPrice: "1500.00", amount: 150000 }],
    });
    expect(card.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(card.pdfUrl).toBeUndefined();
    const again = await previewed(service(arca), { draftId: draft.id });
    expect(again.card.hash).toBe(card.hash);
  });

  it("refuses data ARCA would reject, with the field, before anything is sent", async () => {
    const { arca, issue } = fakeArca();
    const invoices = service(arca);
    const early = await invoices.prepare({ ...FULL, paymentDate: "2026-12-10" }, NOW);
    expect(early).toMatchObject({ kind: "invalid" });
    expect(early.kind === "invalid" && early.message).toContain("export.paymentDate");
    const late = await invoices.prepare({ ...FULL, date: "2027-01-04" }, NOW);
    expect(late.kind === "invalid" && late.message).toContain("date");
    expect(await invoices.prepare({ ...FULL, amount: 10.005 }, NOW)).toMatchObject({ kind: "invalid", message: expect.stringContaining("dos decimales") });
    expect(await invoices.prepare({ ...FULL, country: "Narnia" }, NOW)).toMatchObject({ kind: "invalid", message: expect.stringContaining("Narnia") });
    expect(issue).not.toHaveBeenCalled();
  });

  it("reuses the client and habits of the last authorized invoice, but not the amount or the period", async () => {
    const { arca } = fakeArca();
    const invoices = service(arca);
    const first = await previewed(invoices);
    await invoices.issue(first.draft.id, first.card.hash, NOW);
    const next = await invoices.prepare({}, NOW);
    expect(next.kind).toBe("incomplete");
    if (next.kind !== "incomplete") return;
    expect(next.missing.map((entry) => entry.field)).toEqual(["period", "amount"]);
    expect(next.draft.fields).toMatchObject({ clientName: "Socio Virtual LLC", countryCode: 212, concept: "Servicios de desarrollo de software", paymentTerms: "Transferencia bancaria", language: "en" });
  });
});

describe("issuing", () => {
  it("refuses a hash that is not the current preview's", async () => {
    const { arca, issue } = fakeArca();
    const invoices = service(arca);
    const first = await previewed(invoices);
    const changed = await previewed(invoices, { draftId: first.draft.id, amount: 1600 });
    expect(changed.card.hash).not.toBe(first.card.hash);
    const outcome = await invoices.issue(first.draft.id, first.card.hash, NOW);
    expect(outcome).toMatchObject({ refused: "invalid", message: "Los datos cambiaron: revisá la nueva vista previa.", card: { hash: changed.card.hash, status: "previewed" } });
    expect(issue).not.toHaveBeenCalled();
  });

  it("issues once with the draft id as idempotency key, even on a double click", async () => {
    const { arca, issue } = fakeArca();
    const invoices = service(arca);
    const { card } = await previewed(invoices);
    const [first, second] = await Promise.all([invoices.issue(card.draftId, card.hash, NOW), invoices.issue(card.draftId, card.hash, NOW)]);
    expect(issue).toHaveBeenCalledTimes(1);
    expect(issue.mock.calls[0]?.[1]).toMatchObject({ idempotencyKey: card.draftId });
    for (const outcome of [first, second]) {
      expect(outcome.refused).toBeUndefined();
      expect(outcome.card).toMatchObject({ status: "authorized", number: 12, cae: CAE, caeDueDate: "2026-12-28", pdfUrl: `/api/invoices/${card.draftId}/pdf` });
    }
    expect(second.message).toContain("Ya estaba emitida");
  });

  it("after a timeout asks ARCA with recover instead of sending again", async () => {
    const { arca, issue, recover } = fakeArca();
    issue.mockResolvedValueOnce(indeterminate({ kind: "aborted" }));
    recover.mockResolvedValueOnce(authorized(5, 12));
    const invoices = service(arca);
    const { card } = await previewed(invoices);
    const unknown = await invoices.issue(card.draftId, card.hash, NOW);
    expect(unknown.card).toMatchObject({ status: "indeterminate", message: expect.stringContaining("no se duplica") });
    const settled = await invoices.issue(card.draftId, card.hash, NOW);
    expect(recover).toHaveBeenCalledWith(card.draftId, expect.anything());
    expect(issue).toHaveBeenCalledTimes(1);
    expect(settled.card).toMatchObject({ status: "authorized", cae: CAE });
  });

  it("sends again with the same key only when ARCA confirms the number is still free", async () => {
    const { arca, issue, recover } = fakeArca();
    issue.mockResolvedValueOnce(indeterminate({ kind: "failed", error: { name: "ArcaTransportError", message: "socket hang up" } }));
    recover.mockResolvedValueOnce(indeterminate({ kind: "not_found" }));
    const invoices = service(arca);
    const { card } = await previewed(invoices);
    await invoices.issue(card.draftId, card.hash, NOW);
    const settled = await invoices.issue(card.draftId, card.hash, NOW);
    expect(issue).toHaveBeenCalledTimes(2);
    expect(issue.mock.calls.map((call) => call[1].idempotencyKey)).toEqual([card.draftId, card.draftId]);
    expect(settled.card?.status).toBe("authorized");
  });

  it("keeps a conflict and a rejection with ARCA's words, and a new preview gets a new draft", async () => {
    const { arca, issue } = fakeArca();
    issue.mockResolvedValueOnce({
      kind: "conflict",
      service: "wsfex",
      attempted: { salesPoint: 5, voucherType: 19, number: 12 },
      attempt: { ...evidence, kind: "indeterminate", reason: "transport_error" },
      found: { voucherClass: "E", number: 12, receiverName: "Otra SA" },
      reason: "fiscal data differ",
    });
    const invoices = service(arca);
    const { card } = await previewed(invoices);
    const conflict = await invoices.issue(card.draftId, card.hash, NOW);
    expect(conflict.card).toMatchObject({ status: "conflict", message: expect.stringContaining("Otra SA") });
    const again = await previewed(invoices, { draftId: card.draftId });
    expect(again.draft.id).not.toBe(card.draftId);

    issue.mockResolvedValueOnce({
      kind: "rejected",
      service: "wsfex",
      attempted: { salesPoint: 5, voucherType: 19, number: 13 },
      issues: [{ service: "wsfex", operation: "FEXAuthorize", source: "error", category: "business", code: "2053", message: "La cotización no es la del día hábil anterior" }],
      authorization: { ...evidence, kind: "rejected", result: "R", resultLevel: "header" },
    });
    const rejected = await invoices.issue(again.card.draftId, again.card.hash, NOW);
    expect(rejected.card).toMatchObject({ status: "rejected", message: expect.stringContaining("2053: La cotización") });
    expect(await invoices.issue(again.card.draftId, again.card.hash, NOW)).toMatchObject({ card: { status: "rejected" } });
    expect(issue).toHaveBeenCalledTimes(2);
  });

  it("goes back to the preview when the SDK refuses before sending", async () => {
    const { arca, issue } = fakeArca();
    issue.mockRejectedValueOnce(new ArcaInputError("date must be from …", { code: "ARCA_INPUT_DATE_OUTSIDE_WINDOW", field: "date" }));
    const invoices = service(arca);
    const { card } = await previewed(invoices);
    const outcome = await invoices.issue(card.draftId, card.hash, NOW);
    expect(outcome).toMatchObject({ refused: "invalid", card: { status: "previewed", message: expect.stringContaining("No se emitió") } });
  });

  it("keeps a stored draft across a restart, and a send cut by it becomes unknown", async () => {
    const { arca, issue } = fakeArca();
    const { card } = await previewed(service(arca));
    const restarted = service(arca);
    expect(restarted.cardFor(card.draftId)).toMatchObject({ status: "previewed", hash: card.hash });
    expect((await restarted.issue(card.draftId, card.hash, NOW)).card?.status).toBe("authorized");
    expect(issue).toHaveBeenCalledTimes(1);

    const drafts = new InvoiceDraftStore(db);
    const second = await previewed(service(arca));
    drafts.save({ ...second.draft, status: "issuing" });
    expect(service(arca).cardFor(second.draft.id)).toMatchObject({ status: "indeterminate", message: expect.stringContaining("Se cortó") });
  });
});

describe("lookups", () => {
  it("brings an invoice JARVIS did not store from ARCA and prints it", async () => {
    const { arca, lookupVoucher } = fakeArca();
    const info: WsfexVoucherInfo = {
      id: 5,
      voucherType: 19,
      number: 3,
      salesPoint: 5,
      voucherDate: "20261201",
      destination: 203,
      receiverName: "Exemplo Ltda.",
      receiverAddress: "Av. Paulista 1000",
      receiverTaxId: "12.345.678/0001-95",
      currencyId: "DOL",
      exchangeRate: "1000",
      totalAmount: 200,
      paymentTerms: "Transferencia",
      language: 1,
      items: [{ description: "Soporte", unit: 7, quantity: "1", unitPrice: "200", amount: 200 }],
      paymentDate: "20261210",
      cae: CAE,
      caeExpiry: "20261211",
      result: "A",
    };
    lookupVoucher.mockResolvedValueOnce({ kind: "found", service: "wsfex", operation: "FEXGetCMP", voucher: info, observations: [], raw: {} });
    const invoices = service(arca);
    const outcome = await invoices.get(3, NOW);
    expect(outcome.card).toMatchObject({ status: "authorized", number: 3, country: "BRASIL", total: 20000, cae: CAE, caeDueDate: "2026-12-11" });
    expect((await invoices.get(3, NOW)).card?.draftId).toBe(outcome.card?.draftId);
    expect(lookupVoucher).toHaveBeenCalledTimes(1);
    expect(await invoices.get(4, NOW)).toMatchObject({ refused: "not_found" });
  });

  it("builds the PDF with the CAE, its due date and ARCA's QR for that voucher", async () => {
    const { arca } = fakeArca();
    const invoices = service(arca);
    const { card } = await previewed(invoices);
    await invoices.issue(card.draftId, card.hash, NOW);
    const pdf = await invoices.pdf(card.draftId);
    expect(pdf?.name).toBe("factura-e-00005-00000012.pdf");
    expect(pdf?.data.subarray(0, 5).toString()).toBe("%PDF-");
    const raw = pdf?.data.toString("latin1") ?? "";
    const qr = /https:\/\/www\.arca\.gob\.ar\/fe\/qr\/\?p=([A-Za-z0-9+/=]+)/.exec(raw);
    expect(qr).not.toBeNull();
    expect(JSON.parse(Buffer.from(qr?.[1] ?? "", "base64").toString("utf8"))).toMatchObject({
      ver: 1,
      fecha: "2026-12-18",
      cuit: Number(TAX_ID),
      ptoVta: 5,
      tipoCmp: 19,
      nroCmp: 12,
      importe: 1500,
      moneda: "DOL",
      ctz: 1050.5,
      tipoCodAut: "E",
      codAut: Number(CAE),
    });
    const draft = new InvoiceDraftStore(db).get(card.draftId);
    if (!draft?.data || !draft.voucher) throw new Error("missing draft");
    const definition = JSON.stringify(invoiceDefinition({ data: draft.data, voucher: draft.voucher, environment: "test", issuer: { taxId: TAX_ID }, qrUrl: qr?.[0] ?? "" }));
    expect(definition).toContain(`C.A.E. N° ${CAE}`);
    expect(definition).toContain("Fecha Vto.: 28/12/2026");
    expect(definition).toContain("HOMOLOGACIÓN — SIN VALIDEZ FISCAL");
    expect(definition).toContain(`"qr":"${qr?.[0]}"`);
    expect(await invoices.pdf(crypto.randomUUID())).toBeUndefined();
  });

  it("serves the PDF only to the owner", async () => {
    const { arca } = fakeArca();
    const invoices = service(arca);
    const { card } = await previewed(invoices);
    await invoices.issue(card.draftId, card.hash, NOW);
    const app = Fastify();
    let owner = false;
    registerInvoiceRoutes(app, { requireOwner: () => owner }, invoices);
    expect((await app.inject(`/api/invoices/${card.draftId}/pdf`)).statusCode).toBe(401);
    owner = true;
    const response = await app.inject(`/api/invoices/${card.draftId}/pdf`);
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("application/pdf");
    expect((await app.inject(`/api/invoices/${crypto.randomUUID()}/pdf`)).statusCode).toBe(404);
    await app.close();
  });
});

describe("ARCA store and setup", () => {
  it("adds atomically and serializes holders of a lock, taking over an expired lease", async () => {
    const store = new SqliteArcaStore(db, 200);
    expect(await store.add("k", "a")).toBe(true);
    expect(await store.add("k", "b")).toBe(false);
    expect(await store.get("k")).toBe("a");
    await store.set("k", "c");
    expect(await store.get("k")).toBe("c");
    await store.delete("k");
    expect(await store.get("k")).toBeNull();

    const order: string[] = [];
    const hold = (name: string) => store.withLock("lock", async () => {
      order.push(`${name}:in`);
      await new Promise((resolve) => setTimeout(resolve, 30));
      order.push(`${name}:out`);
    });
    await Promise.all([hold("a"), hold("b")]);
    expect(order).toEqual(["a:in", "a:out", "b:in", "b:out"]);

    db.prepare("INSERT INTO arca_locks (key, owner, expires_at) VALUES ('dead', 'gone', ?)").run(Date.now() - 1);
    expect(await store.withLock("dead", async () => "taken")).toBe("taken");
  });

  it("names every missing setting and starts once the files are readable", () => {
    expect(createInvoicing({ environment: "test" }, db, "America/Argentina/Buenos_Aires")).toEqual({
      missing: ["ARCA_TAX_ID", "ARCA_CERTIFICATE_FILE", "ARCA_PRIVATE_KEY_FILE", "ARCA_POINT_OF_SALE"],
    });
    const dir = mkdtempSync(join(tmpdir(), "jarvis-arca-"));
    dirs.push(dir);
    writeFileSync(join(dir, "cert.pem"), FAKE_CERTIFICATE);
    writeFileSync(join(dir, "key.pem"), FAKE_KEY);
    const config = { environment: "test" as const, taxId: TAX_ID, certificateFile: join(dir, "cert.pem"), privateKeyFile: join(dir, "missing.pem"), pointOfSale: "5" };
    expect(createInvoicing(config, db, "UTC")).toEqual({ missing: ["ARCA_PRIVATE_KEY_FILE"] });
    expect("service" in createInvoicing({ ...config, privateKeyFile: join(dir, "key.pem") }, db, "UTC")).toBe(true);
  });
});

describe("invoice tools", () => {
  function context(invoicing: ToolServices["invoicing"], ownerAuthored = true, turnId = "turn-1") {
    const cards: Card[] = [];
    const ctx: ToolContext = {
      services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [], ...(invoicing ? { invoicing } : {}) },
      conversationId: "conv-1",
      turnId,
      now: () => NOW,
      security: { tainted: false, taintSources: new Set(), ownerAuthored, authorizeWrite: async () => true },
      emitCard: (card) => cards.push(card),
      emitPlayerCommand: () => {},
    };
    return { ctx, cards };
  }
  const tool = (name: string) => toolsByName.get(name as never) as AnyToolDefinition;

  it("says which settings are missing, by name only", async () => {
    const { ctx } = context({ missing: ["ARCA_TAX_ID", "ARCA_CERTIFICATE_FILE"] });
    expect(await runTool(ctx, tool("arca_invoice_last"), {})).toMatchObject({
      ok: false,
      error: { code: "not_connected", message: expect.stringContaining("Falta: ARCA_TAX_ID, ARCA_CERTIFICATE_FILE") },
    });
  });

  it("previews with a card and issues only in a later turn the owner wrote", async () => {
    const { arca, issue } = fakeArca();
    const invoicing = { service: service(arca) };
    const { ctx, cards } = context(invoicing);
    const prepared = await runTool(ctx, tool("arca_invoice_prepare"), FULL);
    expect(prepared).toMatchObject({ ok: true, items: [{ status: "vista previa, esperando el OK del dueño", total: "USD 1.500,00" }] });
    const card = cards[0];
    if (card?.kind !== "invoice") throw new Error("expected the invoice card");

    const foreign = context(invoicing, false);
    expect(await runTool(foreign.ctx, tool("arca_invoice_issue"), { draftId: card.draftId, hash: card.hash })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(issue).not.toHaveBeenCalled();

    expect(await runTool(ctx, tool("arca_invoice_issue"), { draftId: card.draftId, hash: card.hash })).toMatchObject({ ok: false, error: { message: expect.stringContaining("mismo turno") } });
    expect(issue).not.toHaveBeenCalled();

    const answer = context(invoicing, true, "turn-2");
    const issued = await runTool(answer.ctx, tool("arca_invoice_issue"), { draftId: card.draftId, hash: card.hash });
    expect(issued).toMatchObject({ ok: true, items: [{ number: "00005-00000012", cae: CAE, pdfUrl: `/api/invoices/${card.draftId}/pdf` }] });
    expect(answer.cards.at(-1)).toMatchObject({ kind: "invoice", status: "authorized" });
    expect(issue).toHaveBeenCalledTimes(1);
  });
});
