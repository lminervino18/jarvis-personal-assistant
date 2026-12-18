import { randomUUID } from "node:crypto";
import type { InvoiceCard, ToolInput } from "@jarvis/contracts";
import {
  ArcaAuthenticationError,
  ArcaInputError,
  ArcaLockTimeoutError,
  arcaQrUrl,
  toArcaSafeErrorMetadata,
  type ArcaFiscalIssue,
  type ExportIssueInput,
  type ExportIssueOutcome,
  type ExportPreview,
  type IssueOutcome,
  type WsfexService,
  type WsfexVoucherInfo,
} from "facturas";
import type { SqliteArcaStore } from "./arca-store.js";
import {
  ARCA_CURRENCY,
  currencyCode,
  exportInput,
  FACTURA_E,
  invoiceData,
  invoiceHash,
  invoiceTotal,
  isCalendarDay,
  isComplete,
  isoDay,
  missingFields,
  previousBusinessDay,
  todayIn,
  type ArcaEnvironment,
  type InvoiceData,
  type InvoiceFields,
  type MissingField,
} from "./invoice-data.js";
import type { DraftStatus, InvoiceDraft, InvoiceDraftStore } from "./invoice-drafts.js";
import { formatCents, formatDay, renderInvoicePdf, voucherNumber } from "./invoice-pdf.js";

type Recovered = IssueOutcome<{ service?: "wsfe" | "wsmtxca" }> | ExportIssueOutcome;

/** The part of the SDK client the service uses; tests replace it, so ARCA is never called from them. */
export interface ArcaGateway {
  preview(input: ExportIssueInput): ExportPreview;
  issue(input: ExportIssueInput, options: { idempotencyKey: string; abortSignal?: AbortSignal }): Promise<ExportIssueOutcome>;
  recover(idempotencyKey: string, options: { abortSignal?: AbortSignal }): Promise<Recovered>;
  lastAuthorized(sequence: { salesPoint: number; voucherType: number }): Promise<number>;
  wsfex: Pick<WsfexService, "getExchangeRate" | "getCountries" | "lookupVoucher">;
}

export interface InvoiceServiceOptions {
  arca: ArcaGateway;
  /** Its lease lock keeps one send at a time per point of sale, across processes. */
  store: Pick<SqliteArcaStore, "withLock">;
  drafts: InvoiceDraftStore;
  environment: ArcaEnvironment;
  taxId: string;
  pointOfSale: number;
  timezone: string;
  issuer?: { name?: string; address?: string };
  issueTimeoutMs?: number;
}

export type PrepareRequest = ToolInput<"arca_invoice_prepare">;

export type PrepareOutcome =
  | { kind: "incomplete"; draft: InvoiceDraft; missing: MissingField[] }
  | { kind: "invalid"; message: string; draft?: InvoiceDraft; upstream?: boolean }
  | { kind: "previewed"; draft: InvoiceDraft; card: InvoiceCard };

/** What an issue attempt or a lookup leaves: a line for the owner and the card to show. */
export interface InvoiceOutcome {
  /** Set when nothing reached ARCA in this call, with the reason. */
  refused?: "not_found" | "invalid" | "upstream";
  message: string;
  card?: InvoiceCard;
}

interface Country {
  code: number;
  name: string;
}

const ISSUE_TIMEOUT_MS = 120_000;
const LOOKUP_TIMEOUT_MS = 60_000;
const STALE = "Los datos cambiaron: revisá la nueva vista previa.";
const ASK_AGAIN = "Tocá «Consultar a ARCA» o pedímelo: primero se fija si quedó emitida, así no se duplica.";
const INTERRUPTED = `Se cortó mientras se emitía. ${ASK_AGAIN}`;

function safeMessage(error: unknown): string {
  return toArcaSafeErrorMetadata(error).message.slice(0, 300);
}

function issuesText(issues: readonly ArcaFiscalIssue[]): string {
  return issues.map((issue) => (issue.code ? `${issue.code}: ${issue.message}` : issue.message)).join(" · ").slice(0, 800);
}

function normalized(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Errors the SDK throws before any request reaches ARCA in that call. */
function beforeSending(error: unknown): boolean {
  return error instanceof ArcaInputError || error instanceof ArcaAuthenticationError || error instanceof ArcaLockTimeoutError;
}

function isExport(outcome: Recovered): outcome is ExportIssueOutcome {
  return "service" in outcome && outcome.service === "wsfex";
}

function cents(amount: number): number | undefined {
  const value = Math.round(amount * 100);
  return Math.abs(amount * 100 - value) < 1e-6 ? value : undefined;
}

function defined(fields: InvoiceFields): InvoiceFields {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as InvoiceFields;
}

const LANGUAGES = { 1: "es", 2: "en", 3: "pt" } as const;

/**
 * Factura E for exports of services through ARCA's WSFEX: drafts the owner fills in the chat, a
 * preview whose hash binds his OK to the exact data, one send per draft with the draft id as the
 * SDK's idempotency key, and a recovery that asks ARCA before any new send.
 */
export class InvoiceService {
  private countries?: Promise<Country[]>;

  constructor(private readonly options: InvoiceServiceOptions) {
    options.drafts.settleInterrupted(INTERRUPTED, new Date());
  }

  get environment(): ArcaEnvironment {
    return this.options.environment;
  }

  /** The turn that showed a draft's latest preview. */
  previewTurn(draftId: string): string | undefined {
    return this.options.drafts.get(draftId)?.previewTurn;
  }

  async prepare(request: PrepareRequest, now: Date, turnId?: string): Promise<PrepareOutcome> {
    const start = this.startingPoint(request, now);
    if ("refused" in start) return { kind: "invalid", message: start.refused };
    const amountCents = request.amount === undefined ? undefined : cents(request.amount);
    if (request.amount !== undefined && amountCents === undefined) return { kind: "invalid", message: "El importe puede tener como mucho dos decimales." };
    const badDay = [request.date, request.paymentDate].find((day) => day !== undefined && !isCalendarDay(day));
    if (badDay) return { kind: "invalid", message: `La fecha ${badDay} no existe.` };
    const country = request.country ? await this.country(request.country) : undefined;
    if (typeof country === "string") return { kind: "invalid", message: country, upstream: country.startsWith("No pude") };

    const fields = { ...start.fields, ...defined(this.given(request, amountCents, country)) };
    const draft: InvoiceDraft = { id: start.id, environment: this.options.environment, fields, status: "draft", createdAt: start.createdAt, updatedAt: now.toISOString() };
    if (!isComplete(fields)) {
      this.options.drafts.save(draft);
      return { kind: "incomplete", draft, missing: missingFields(fields) };
    }

    const date = fields.date ?? todayIn(this.options.timezone, now);
    const rate = await this.exchangeRate(fields.currency ?? ARCA_CURRENCY.USD, date);
    if (typeof rate === "string") {
      this.options.drafts.save({ ...draft, message: rate });
      return { kind: "invalid", message: rate, draft, upstream: true };
    }
    const data = invoiceData(fields, { pointOfSale: this.options.pointOfSale, date, exchangeRate: rate.rate, ...(rate.date ? { exchangeRateDate: rate.date } : {}) });
    const problem = this.check(data);
    if (problem) {
      this.options.drafts.save({ ...draft, message: problem });
      return { kind: "invalid", message: problem, draft };
    }
    const previewed: InvoiceDraft = { ...draft, data, hash: invoiceHash(this.options.environment, this.options.taxId, data), status: "previewed", ...(turnId ? { previewTurn: turnId } : {}) };
    this.options.drafts.save(previewed);
    return { kind: "previewed", draft: previewed, card: this.card(previewed) as InvoiceCard };
  }

  /**
   * Issues the draft only when `hash` is the one of its current preview. A repeated call never sends
   * twice: an authorized draft answers its voucher, and one whose outcome is unknown asks ARCA first.
   */
  async issue(draftId: string, hash: string, now: Date): Promise<InvoiceOutcome> {
    const draft = this.options.drafts.get(draftId);
    if (!draft || draft.environment !== this.options.environment) return { refused: "not_found", message: "No encuentro esa factura." };
    const pointOfSale = draft.data?.pointOfSale ?? this.options.pointOfSale;
    return this.options.store.withLock(`jarvis:invoice:${this.options.environment}:${pointOfSale}`, () => this.issueLocked(draftId, hash, now));
  }

  /** An authorized Factura E by its number on JARVIS's point of sale: from the database, or from ARCA. */
  async get(number: number, now: Date): Promise<InvoiceOutcome> {
    const { environment, pointOfSale } = this.options;
    const local = this.options.drafts.authorized(environment, pointOfSale, number);
    if (local) return { message: this.summary(local), card: this.card(local) };
    let found;
    try {
      found = await this.options.arca.wsfex.lookupVoucher({ salesPoint: pointOfSale, voucherType: FACTURA_E, number, abortSignal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) });
    } catch (error) {
      return { refused: "upstream", message: `No pude consultar a ARCA: ${safeMessage(error)}` };
    }
    if (found.kind === "not_found" || !found.voucher.cae) return { refused: "not_found", message: `ARCA no tiene autorizada la factura E ${voucherNumber(pointOfSale, number)}.` };
    const imported = await this.imported(found.voucher, now);
    this.options.drafts.save(imported);
    return { message: this.summary(imported), card: this.card(imported) };
  }

  /** The last number ARCA authorized on JARVIS's point of sale, with that invoice. */
  async last(now: Date): Promise<InvoiceOutcome & { number: number }> {
    const { pointOfSale } = this.options;
    let number: number;
    try {
      number = await this.options.arca.lastAuthorized({ salesPoint: pointOfSale, voucherType: FACTURA_E });
    } catch (error) {
      return { refused: "upstream", number: 0, message: `No pude consultar a ARCA: ${safeMessage(error)}` };
    }
    if (number === 0) return { number, message: `Todavía no hay facturas E autorizadas en el punto de venta ${pointOfSale}.` };
    return { ...(await this.get(number, now)), number };
  }

  /** The card of a draft once it has a preview; undefined while data are missing. */
  card(draft: InvoiceDraft): InvoiceCard | undefined {
    const { data, hash } = draft;
    if (!data || !hash || draft.status === "draft") return undefined;
    const authorized = draft.status === "authorized" && draft.voucher;
    return {
      kind: "invoice",
      draftId: draft.id,
      hash,
      status: draft.status,
      environment: draft.environment,
      issuerTaxId: this.options.taxId,
      pointOfSale: data.pointOfSale,
      ...(draft.voucher ? { number: draft.voucher.number } : {}),
      client: {
        name: data.client.name,
        address: data.client.address,
        ...(data.client.taxId ? { taxId: data.client.taxId } : {}),
        ...(data.client.countryTaxId ? { countryTaxId: data.client.countryTaxId } : {}),
      },
      country: data.client.countryName.slice(0, 100),
      concept: data.concept.slice(0, 200),
      ...(data.period ? { period: data.period } : {}),
      date: data.date,
      paymentDate: data.paymentDate,
      paymentTerms: data.paymentTerms,
      language: data.language,
      currency: currencyCode(data.currency),
      exchangeRate: data.exchangeRate,
      ...(data.exchangeRateDate ? { exchangeRateDate: data.exchangeRateDate } : {}),
      items: data.items.slice(0, 50).map(({ description, quantity, unitPrice, amount }) => ({ description, quantity, unitPrice, amount })),
      total: invoiceTotal(data),
      ...(authorized ? { cae: authorized.cae, caeDueDate: authorized.caeExpiry, pdfUrl: `/api/invoices/${draft.id}/pdf` } : {}),
      ...(draft.message ? { message: draft.message.slice(0, 1000) } : {}),
      updatedAt: draft.updatedAt,
    };
  }

  /** The card as it is now, for a card kept in the history. */
  cardFor(draftId: string): InvoiceCard | undefined {
    const draft = this.options.drafts.get(draftId);
    return draft ? this.card(draft) : undefined;
  }

  /** The PDF of an authorized invoice, made from the data ARCA authorized. */
  async pdf(draftId: string): Promise<{ name: string; data: Buffer } | undefined> {
    const draft = this.options.drafts.get(draftId);
    if (draft?.status !== "authorized" || !draft.data || !draft.voucher) return undefined;
    const { data, voucher } = draft;
    const qrUrl = arcaQrUrl({
      taxId: this.options.taxId,
      salesPoint: data.pointOfSale,
      voucherType: FACTURA_E,
      number: voucher.number,
      date: data.date,
      total: invoiceTotal(data),
      currency: data.currency,
      exchangeRate: data.exchangeRate,
      cae: voucher.cae,
    });
    const pdf = await renderInvoicePdf({ data, voucher, environment: draft.environment, issuer: { taxId: this.options.taxId, ...this.options.issuer }, qrUrl });
    return { name: `factura-e-${voucherNumber(data.pointOfSale, voucher.number)}.pdf`, data: pdf };
  }

  private startingPoint(request: PrepareRequest, now: Date): { id: string; createdAt: string; fields: InvoiceFields } | { refused: string } {
    const fresh = (fields: InvoiceFields) => ({ id: randomUUID(), createdAt: now.toISOString(), fields });
    if (!request.draftId) return fresh(this.defaults(request.clientName));
    const existing = this.options.drafts.get(request.draftId);
    if (!existing || existing.environment !== this.options.environment) return { refused: "No encuentro ese borrador de factura." };
    switch (existing.status) {
      case "draft":
      case "previewed":
        return { id: existing.id, createdAt: existing.createdAt, fields: existing.fields };
      case "rejected":
      case "conflict":
        return fresh(existing.fields);
      case "authorized":
        return { refused: "Esa factura ya está emitida. Para corregirla hace falta una nota de crédito, que JARVIS todavía no emite." };
      case "issuing":
      case "indeterminate":
        return { refused: "Esa factura quedó sin resultado confirmado: antes de cambiarla hay que consultar a ARCA con arca_invoice_issue o el botón de la tarjeta. No se duplica." };
    }
  }

  /** The client and billing habits of the last authorized invoice to that client (or to anyone): never the amount, the period or the dates. */
  private defaults(clientName: string | undefined): InvoiceFields {
    const last = this.options.drafts.recentAuthorized().find((draft) => draft.data && (!clientName || normalized(draft.data.client.name) === normalized(clientName)));
    if (!last?.data) return {};
    const { client, currency, paymentTerms, language, paidInForeignCurrency } = last.data;
    return defined({
      clientName: client.name,
      clientAddress: client.address,
      countryCode: client.country,
      countryName: client.countryName,
      clientTaxId: client.taxId,
      clientCountryTaxId: client.countryTaxId,
      concept: last.fields.concept,
      currency,
      paymentTerms: paymentTerms || undefined,
      language,
      paidInForeignCurrency,
    });
  }

  private given(request: PrepareRequest, amountCents: number | undefined, country: Country | undefined): InvoiceFields {
    return {
      clientName: request.clientName,
      clientAddress: request.clientAddress,
      countryCode: country?.code,
      countryName: country?.name,
      clientTaxId: request.clientTaxId,
      clientCountryTaxId: request.clientCountryTaxId,
      concept: request.concept,
      period: request.period,
      amountCents,
      currency: request.currency ? ARCA_CURRENCY[request.currency] : undefined,
      date: request.date,
      paymentDate: request.paymentDate,
      paymentTerms: request.paymentTerms,
      language: request.language,
      paidInForeignCurrency: request.paidInForeignCurrency,
      observations: request.observations,
    };
  }

  private countryList(): Promise<Country[]> {
    this.countries ??= this.options.arca.wsfex.getCountries().then((list) => list.map((entry) => ({ code: Number(entry.id), name: entry.description })));
    this.countries.catch(() => {
      this.countries = undefined;
    });
    return this.countries;
  }

  private async country(query: string): Promise<Country | string> {
    let list: Country[];
    try {
      list = await this.countryList();
    } catch (error) {
      return `No pude leer la tabla de países de ARCA: ${safeMessage(error)}`;
    }
    if (/^\d{1,3}$/.test(query)) return list.find((entry) => entry.code === Number(query)) ?? `ARCA no tiene el país con código ${query}.`;
    const wanted = normalized(query);
    const exact = list.filter((entry) => normalized(entry.name) === wanted);
    const matches = exact.length > 0 ? exact : list.filter((entry) => normalized(entry.name).includes(wanted));
    if (matches.length === 1) return matches[0] as Country;
    if (matches.length === 0) return `No encuentro «${query}» en la tabla de países de ARCA.`;
    return `«${query}» coincide con varios países de ARCA: ${matches.slice(0, 5).map((entry) => `${entry.name} (${entry.code})`).join(", ")}. Pasá el código.`;
  }

  private async exchangeRate(currency: string, date: string): Promise<{ rate: string; date?: string } | string> {
    if (currency === ARCA_CURRENCY.ARS) return { rate: "1" };
    try {
      const quote = await this.options.arca.wsfex.getExchangeRate({ currencyId: currency, date: previousBusinessDay(date) });
      return { rate: quote.rate, date: quote.date };
    } catch (error) {
      return `No pude leer la cotización de ARCA: ${safeMessage(error)}`;
    }
  }

  private check(data: InvoiceData): string | undefined {
    try {
      this.options.arca.preview(exportInput(data));
      return undefined;
    } catch (error) {
      if (error instanceof ArcaInputError) return `ARCA no aceptaría estos datos (${error.field ?? "factura"}): ${error.message}`;
      throw error;
    }
  }

  private async issueLocked(draftId: string, hash: string, now: Date): Promise<InvoiceOutcome> {
    const draft = this.options.drafts.get(draftId);
    if (!draft?.data || !draft.hash || draft.status === "draft") return { refused: "invalid", message: "A esa factura le faltan datos: primero armá la vista previa." };
    const card = this.card(draft);
    if (draft.hash !== hash) return { refused: "invalid", message: STALE, ...(card ? { card } : {}) };
    if (invoiceHash(draft.environment, this.options.taxId, draft.data) !== draft.hash) {
      return { refused: "invalid", message: "Los datos guardados no coinciden con la vista previa: armala de nuevo." };
    }
    switch (draft.status) {
      case "previewed":
        return this.send(draft, "previewed", now);
      case "issuing":
      case "indeterminate":
        return this.reconcile(draft, now);
      case "authorized":
        return { message: `Ya estaba emitida: ${this.summary(draft)}`, ...(card ? { card } : {}) };
      case "rejected":
      case "conflict":
        return { message: `${draft.message ?? "No se pudo emitir."} Corregila y armá una vista previa nueva.`, ...(card ? { card } : {}) };
    }
  }

  /** One send under the SDK's reservation; `fallback` is the state to keep if nothing reached ARCA. */
  private async send(draft: InvoiceDraft, fallback: DraftStatus, now: Date): Promise<InvoiceOutcome> {
    const data = draft.data as InvoiceData;
    this.save({ ...draft, status: "issuing", message: undefined }, now);
    try {
      const outcome = await this.options.arca.issue(exportInput(data), {
        idempotencyKey: draft.id,
        abortSignal: AbortSignal.timeout(this.options.issueTimeoutMs ?? ISSUE_TIMEOUT_MS),
      });
      return this.settle(draft, outcome, now);
    } catch (error) {
      if (!beforeSending(error)) return this.unknown(draft, safeMessage(error), now);
      const kept = this.save({ ...draft, status: fallback, message: `No se emitió: ${safeMessage(error)}` }, now);
      return { refused: "invalid", message: kept.message as string, ...this.cardOf(kept) };
    }
  }

  /** After an unknown outcome: ask ARCA about the reserved number, and send again only if it is still free. */
  private async reconcile(draft: InvoiceDraft, now: Date): Promise<InvoiceOutcome> {
    let outcome: Recovered;
    try {
      outcome = await this.options.arca.recover(draft.id, { abortSignal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) });
    } catch (error) {
      if (error instanceof ArcaInputError && error.code === "ARCA_INPUT_RESERVATION_NOT_FOUND") return this.send(draft, "indeterminate", now);
      return this.unknown(draft, safeMessage(error), now);
    }
    if (!isExport(outcome)) return this.unknown(draft, "ARCA contestó por otro servicio", now);
    if (outcome.kind === "indeterminate" && outcome.lookup.kind === "not_found") return this.send(draft, "indeterminate", now);
    return this.settle(draft, outcome, now);
  }

  private settle(draft: InvoiceDraft, outcome: ExportIssueOutcome, now: Date): InvoiceOutcome {
    switch (outcome.kind) {
      case "authorized": {
        const { voucher } = outcome;
        const observations = outcome.recoveredByMatch ? "" : issuesText(outcome.authorization.observations);
        const saved = this.save(
          {
            ...draft,
            status: "authorized",
            voucher: { number: voucher.number, cae: voucher.cae, caeExpiry: voucher.caeExpiry, requestId: voucher.requestId },
            message: observations ? `Observaciones de ARCA: ${observations}` : undefined,
          },
          now,
        );
        return { message: `Emitida: ${this.summary(saved)}`, ...this.cardOf(saved) };
      }
      case "rejected": {
        const saved = this.save({ ...draft, status: "rejected", message: `ARCA la rechazó: ${issuesText(outcome.issues) || "sin detalle"}.` }, now);
        return { message: saved.message as string, ...this.cardOf(saved) };
      }
      case "conflict": {
        const holder = outcome.found.receiverName ? ` (a ${outcome.found.receiverName})` : "";
        const saved = this.save({ ...draft, status: "conflict", message: `El número ${outcome.attempted.number} ya lo tiene otro comprobante${holder}. Hay que armar la factura de nuevo.` }, now);
        return { message: saved.message as string, ...this.cardOf(saved) };
      }
      case "indeterminate":
        return this.unknown(draft, this.lookupText(outcome.lookup), now);
    }
  }

  private lookupText(lookup: Extract<ExportIssueOutcome, { kind: "indeterminate" }>["lookup"]): string {
    switch (lookup.kind) {
      case "not_found":
        return "ARCA no confirmó la emisión y el número sigue libre";
      case "incomplete":
        return `ARCA tiene un comprobante en ese número pero no alcanza para confirmar que sea este (${lookup.reason})`;
      case "failed":
        return `no pude confirmar con ARCA si quedó emitida (${lookup.error.message})`;
      case "aborted":
        return "ARCA tardó demasiado en contestar";
    }
  }

  private unknown(draft: InvoiceDraft, reason: string, now: Date): InvoiceOutcome {
    const saved = this.save({ ...draft, status: "indeterminate", message: `Sin resultado confirmado: ${reason}. ${ASK_AGAIN}` }, now);
    return { message: saved.message as string, ...this.cardOf(saved) };
  }

  private save(draft: InvoiceDraft, now: Date): InvoiceDraft {
    const saved = { ...draft, updatedAt: now.toISOString() };
    this.options.drafts.save(saved);
    return saved;
  }

  private cardOf(draft: InvoiceDraft): { card?: InvoiceCard } {
    const card = this.card(draft);
    return card ? { card } : {};
  }

  private summary(draft: InvoiceDraft): string {
    const { data, voucher } = draft;
    if (!data || !voucher) return "factura sin datos";
    return `factura E ${voucherNumber(data.pointOfSale, voucher.number)} a ${data.client.name} por ${currencyCode(data.currency)} ${formatCents(invoiceTotal(data))}, CAE ${voucher.cae} (vence ${formatDay(voucher.caeExpiry)}).`;
  }

  /** A voucher ARCA authorized on this point of sale that JARVIS had not stored, so it can be shown and printed. */
  private async imported(voucher: WsfexVoucherInfo, now: Date): Promise<InvoiceDraft> {
    const countries = await this.countryList().catch(() => [] as Country[]);
    const date = isoDay(voucher.voucherDate) ?? todayIn(this.options.timezone, now);
    const data: InvoiceData = {
      pointOfSale: voucher.salesPoint,
      date,
      client: {
        name: voucher.receiverName,
        address: voucher.receiverAddress,
        country: voucher.destination,
        countryName: countries.find((entry) => entry.code === voucher.destination)?.name ?? String(voucher.destination),
        ...(voucher.receiverTaxId ? { taxId: voucher.receiverTaxId } : {}),
        ...(voucher.receiverCountryTaxId ? { countryTaxId: voucher.receiverCountryTaxId } : {}),
      },
      concept: voucher.items[0]?.description ?? "",
      currency: voucher.currencyId,
      exchangeRate: voucher.exchangeRate ?? "1",
      paymentTerms: voucher.paymentTerms ?? "",
      paymentDate: isoDay(voucher.paymentDate) ?? date,
      language: LANGUAGES[voucher.language as keyof typeof LANGUAGES] ?? "es",
      items: voucher.items.map((item) => ({
        description: item.description,
        unit: item.unit,
        quantity: String(item.quantity ?? "1"),
        unitPrice: item.unitPrice ?? item.amount.toFixed(2),
        amount: Math.round(item.amount * 100),
      })),
      ...(voucher.observations ? { observations: voucher.observations } : {}),
    };
    return {
      id: randomUUID(),
      environment: this.options.environment,
      fields: {},
      data,
      hash: invoiceHash(this.options.environment, this.options.taxId, data),
      status: "authorized",
      voucher: { number: voucher.number, cae: voucher.cae ?? "", caeExpiry: isoDay(voucher.caeExpiry) ?? "", ...(voucher.id !== undefined ? { requestId: voucher.id } : {}) },
      message: "Traída de ARCA: no la preparó JARVIS.",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
  }
}
