import { createHash } from "node:crypto";
import type { ExportIssueInput, WsfeDateInput } from "facturas";
import { DateTime } from "luxon";

export type ArcaEnvironment = "test" | "production";
export type InvoiceLanguage = "es" | "en" | "pt";

/** Factura E, the only voucher JARVIS issues. */
export const FACTURA_E = 19;
/** ARCA's «unidades». */
const UNIT = 7;

/** ARCA's ids for the currencies the owner bills in. */
export const ARCA_CURRENCY = { USD: "DOL", EUR: "060", ARS: "PES" } as const;
export type BillingCurrency = keyof typeof ARCA_CURRENCY;

/** The ISO code people read for an ARCA currency id. */
export function currencyCode(arcaId: string): string {
  const known = Object.entries(ARCA_CURRENCY).find(([, id]) => id === arcaId);
  return known ? known[0] : arcaId;
}

/** What the owner said about an invoice so far, plus the defaults taken from his last one. Money in cents. */
export interface InvoiceFields {
  clientName?: string;
  clientAddress?: string;
  countryCode?: number;
  countryName?: string;
  clientTaxId?: string;
  clientCountryTaxId?: string;
  concept?: string;
  period?: string;
  amountCents?: number;
  /** ARCA's currency id. */
  currency?: string;
  date?: string;
  paymentDate?: string;
  paymentTerms?: string;
  language?: InvoiceLanguage;
  paidInForeignCurrency?: boolean;
  observations?: string;
}

export interface InvoiceItem {
  description: string;
  unit: number;
  quantity: string;
  unitPrice: string;
  /** Cents. */
  amount: number;
}

/** The exact fiscal data of one Factura E of services. Money in cents, dates `YYYY-MM-DD`. */
export interface InvoiceData {
  pointOfSale: number;
  date: string;
  client: { name: string; address: string; country: number; countryName: string; taxId?: string; countryTaxId?: string };
  concept: string;
  period?: string;
  currency: string;
  exchangeRate: string;
  exchangeRateDate?: string;
  paidInForeignCurrency?: boolean;
  paymentTerms: string;
  paymentDate: string;
  language: InvoiceLanguage;
  items: InvoiceItem[];
  observations?: string;
}

/** A field the owner still has to give, with the tool input that carries it. */
export interface MissingField {
  field: string;
  label: string;
}

const REQUIRED: { field: string; label: string; present(fields: InvoiceFields): boolean }[] = [
  { field: "clientName", label: "razón social del cliente", present: (f) => Boolean(f.clientName) },
  { field: "clientAddress", label: "domicilio del cliente", present: (f) => Boolean(f.clientAddress) },
  { field: "country", label: "país del cliente", present: (f) => f.countryCode !== undefined },
  { field: "clientTaxId", label: "identificación fiscal del cliente en su país (o la CUIT país)", present: (f) => Boolean(f.clientTaxId || f.clientCountryTaxId) },
  { field: "concept", label: "qué se factura", present: (f) => Boolean(f.concept) },
  { field: "period", label: "período facturado", present: (f) => Boolean(f.period) },
  { field: "amount", label: "importe", present: (f) => f.amountCents !== undefined },
  { field: "paymentTerms", label: "forma de pago", present: (f) => Boolean(f.paymentTerms) },
];

export type CompleteFields = InvoiceFields & Required<Pick<InvoiceFields, "clientName" | "clientAddress" | "countryCode" | "concept" | "period" | "amountCents" | "paymentTerms">>;

export function missingFields(fields: InvoiceFields): MissingField[] {
  return REQUIRED.filter((entry) => !entry.present(fields)).map(({ field, label }) => ({ field, label }));
}

export function isComplete(fields: InvoiceFields): fields is CompleteFields {
  return missingFields(fields).length === 0;
}

function majorUnits(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** The data of a complete draft on a given day: a single line with the concept and the period. */
export function invoiceData(fields: CompleteFields, context: { pointOfSale: number; date: string; exchangeRate: string; exchangeRateDate?: string }): InvoiceData {
  const date = fields.date ?? context.date;
  return {
    pointOfSale: context.pointOfSale,
    date,
    client: {
      name: fields.clientName,
      address: fields.clientAddress,
      country: fields.countryCode,
      countryName: fields.countryName ?? String(fields.countryCode),
      ...(fields.clientTaxId ? { taxId: fields.clientTaxId } : {}),
      ...(fields.clientCountryTaxId ? { countryTaxId: fields.clientCountryTaxId } : {}),
    },
    concept: fields.concept,
    period: fields.period,
    currency: fields.currency ?? ARCA_CURRENCY.USD,
    exchangeRate: context.exchangeRate,
    ...(context.exchangeRateDate ? { exchangeRateDate: context.exchangeRateDate } : {}),
    ...(fields.paidInForeignCurrency !== undefined ? { paidInForeignCurrency: fields.paidInForeignCurrency } : {}),
    paymentTerms: fields.paymentTerms,
    paymentDate: fields.paymentDate ?? date,
    language: fields.language ?? "es",
    items: [{ description: `${fields.concept} — ${fields.period}`, unit: UNIT, quantity: "1", unitPrice: majorUnits(fields.amountCents), amount: fields.amountCents }],
    ...(fields.observations ? { observations: fields.observations } : {}),
  };
}

export function invoiceTotal(data: Pick<InvoiceData, "items">): number {
  return data.items.reduce((total, item) => total + item.amount, 0);
}

function sdkDate(day: string): WsfeDateInput {
  return day as WsfeDateInput;
}

function sdkCurrency(currency: string): ExportIssueInput["currency"] {
  if (currency === ARCA_CURRENCY.USD) return "USD";
  if (currency === ARCA_CURRENCY.ARS) return "ARS";
  return { id: currency };
}

/** The SDK input for this data, always with an explicit date so a retry sends the very same voucher. */
export function exportInput(data: InvoiceData): ExportIssueInput {
  const { client } = data;
  return {
    salesPoint: data.pointOfSale,
    date: sdkDate(data.date),
    to: {
      country: client.country,
      name: client.name,
      address: client.address,
      ...(client.taxId ? { taxId: client.taxId } : {}),
      ...(client.countryTaxId ? { countryTaxId: client.countryTaxId } : {}),
    },
    export: { kind: "services", paymentDate: sdkDate(data.paymentDate) },
    items: data.items.map((item) => ({ description: item.description, unit: item.unit, quantity: Number(item.quantity), unitPrice: item.unitPrice, amount: item.amount })),
    total: invoiceTotal(data),
    currency: sdkCurrency(data.currency),
    exchangeRate: data.exchangeRate,
    ...(data.paidInForeignCurrency !== undefined ? { paidInForeignCurrency: data.paidInForeignCurrency } : {}),
    paymentTerms: data.paymentTerms,
    language: data.language,
    ...(data.observations ? { observations: data.observations } : {}),
  };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** The fingerprint of exactly what would reach ARCA, from whom and where: the owner's OK is bound to it. */
export function invoiceHash(environment: ArcaEnvironment, taxId: string, data: InvoiceData): string {
  return createHash("sha256").update(canonical({ environment, taxId, input: exportInput(data) })).digest("hex");
}

export function isCalendarDay(day: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && DateTime.fromISO(day).isValid;
}

export function todayIn(timezone: string, now: Date): string {
  return DateTime.fromJSDate(now, { zone: timezone }).toISODate() ?? now.toISOString().slice(0, 10);
}

/** The weekday before `day`: ARCA wants the exchange rate of the previous business day for services. */
export function previousBusinessDay(day: string): string {
  let date = DateTime.fromISO(day, { zone: "utc" }).minus({ days: 1 });
  while (date.weekday > 5) date = date.minus({ days: 1 });
  return date.toISODate() ?? day;
}

/** `YYYYMMDD` or `YYYY-MM-DD` as `YYYY-MM-DD`. */
export function isoDay(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const digits = value.replaceAll("-", "");
  return /^\d{8}$/.test(digits) ? `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}` : undefined;
}
