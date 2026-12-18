import type { Content, DocumentDefinition } from "pdfmake";
import { renderDefinition } from "../pdfs/pdf-document.js";
import { currencyCode, invoiceTotal, type ArcaEnvironment, type InvoiceData, type InvoiceLanguage } from "./invoice-data.js";
import type { StoredVoucher } from "./invoice-drafts.js";

const INK = "#0f172a";
const MUTED = "#64748b";
const LINE = "#e2e8f0";
const ALERT = "#b91c1c";
const CONTENT_WIDTH = 499;
/** The norms ask for at least this size for the CAE due date. */
const CAE_DUE_DATE_SIZE = 12;

export interface InvoicePdfInput {
  data: InvoiceData;
  voucher: StoredVoucher;
  environment: ArcaEnvironment;
  issuer: { taxId: string; name?: string; address?: string };
  /** ARCA's QR link for this voucher. */
  qrUrl: string;
}

const LABELS = {
  invoice: { es: "FACTURA", en: "INVOICE", pt: "FATURA" },
  number: { es: "Nº", en: "No.", pt: "Nº" },
  date: { es: "Fecha de emisión", en: "Date", pt: "Data" },
  issuer: { es: "Emisor", en: "Issuer", pt: "Emitente" },
  client: { es: "Cliente", en: "Bill to", pt: "Cliente" },
  address: { es: "Domicilio", en: "Address", pt: "Endereço" },
  country: { es: "País de destino", en: "Country", pt: "País" },
  taxId: { es: "ID impositivo", en: "Tax ID", pt: "ID fiscal" },
  countryTaxId: { es: "CUIT país", en: "Country CUIT", pt: "CUIT país" },
  exportType: { es: "Tipo de exportación", en: "Export type", pt: "Tipo de exportação" },
  services: { es: "Servicios", en: "Services", pt: "Serviços" },
  period: { es: "Período", en: "Period", pt: "Período" },
  paymentTerms: { es: "Forma de pago", en: "Payment terms", pt: "Forma de pagamento" },
  paymentDate: { es: "Fecha de pago", en: "Payment date", pt: "Data de pagamento" },
  currency: { es: "Moneda", en: "Currency", pt: "Moeda" },
  rate: { es: "Cotización", en: "Exchange rate", pt: "Cotação" },
  description: { es: "Descripción", en: "Description", pt: "Descrição" },
  quantity: { es: "Cantidad", en: "Qty", pt: "Qtd." },
  unitPrice: { es: "Precio unitario", en: "Unit price", pt: "Preço unitário" },
  amount: { es: "Importe", en: "Amount", pt: "Valor" },
  total: { es: "Total", en: "Total", pt: "Total" },
  observations: { es: "Observaciones", en: "Notes", pt: "Observações" },
} as const satisfies Record<string, Record<InvoiceLanguage, string>>;

function label(key: keyof typeof LABELS, language: InvoiceLanguage): string {
  const spanish = LABELS[key].es;
  return language === "es" || LABELS[key][language] === spanish ? spanish : `${spanish} / ${LABELS[key][language]}`;
}

const money = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatCents(cents: number): string {
  return money.format(cents / 100);
}

export function formatDay(day: string): string {
  const [year, month, date] = day.split("-");
  return `${date}/${month}/${year}`;
}

export function voucherNumber(pointOfSale: number, number: number): string {
  return `${String(pointOfSale).padStart(5, "0")}-${String(number).padStart(8, "0")}`;
}

function formatTaxId(taxId: string): string {
  return /^\d{11}$/.test(taxId) ? `${taxId.slice(0, 2)}-${taxId.slice(2, 10)}-${taxId.slice(10)}` : taxId;
}

function rule(margin: [number, number, number, number] = [0, 12, 0, 12]): Content {
  return { canvas: [{ type: "line", x1: 0, y1: 0, x2: CONTENT_WIDTH, y2: 0, lineWidth: 0.8, lineColor: LINE }], margin };
}

function facts(rows: [string, string | undefined][]): Content {
  const body = rows.filter((row): row is [string, string] => Boolean(row[1])).map(([name, value]) => [{ text: name, color: MUTED, fontSize: 9 }, { text: value, fontSize: 10 }]);
  return { table: { widths: [130, "*"], body }, layout: "noBorders", margin: [0, 0, 0, 10] };
}

function header(input: InvoicePdfInput): Content {
  const { data, voucher, issuer } = input;
  const language = data.language;
  return {
    columns: [
      {
        stack: [
          { text: issuer.name ?? label("issuer", language), font: "Display", bold: true, fontSize: 13 },
          ...(issuer.address ? [{ text: issuer.address, fontSize: 9, color: MUTED }] : []),
          { text: `CUIT ${formatTaxId(issuer.taxId)}`, fontSize: 9, color: MUTED },
        ],
        width: "*",
      },
      {
        stack: [
          { text: "E", font: "Display", bold: true, fontSize: 28, alignment: "center" },
          { text: "Cód. 19", fontSize: 7.5, color: MUTED, alignment: "center" },
        ],
        width: 60,
      },
      {
        stack: [
          { text: label("invoice", language), font: "Display", bold: true, fontSize: 16, alignment: "right" },
          { text: `${label("number", language)} ${voucherNumber(data.pointOfSale, voucher.number)}`, fontSize: 10, alignment: "right" },
          { text: `${label("date", language)}: ${formatDay(data.date)}`, fontSize: 9, color: MUTED, alignment: "right" },
        ],
        width: "*",
      },
    ],
  };
}

function items(data: InvoiceData): Content {
  const language = data.language;
  const head = [label("description", language), label("quantity", language), label("unitPrice", language), label("amount", language)].map((text, index) => ({
    text,
    bold: true,
    fontSize: 9,
    fillColor: "#f1f5f9",
    ...(index > 0 ? { alignment: "right" as const } : {}),
  }));
  const rows = data.items.map((item) => [
    { text: item.description, fontSize: 9.5 },
    { text: item.quantity, fontSize: 9.5, alignment: "right" as const },
    { text: formatCents(Math.round(Number(item.unitPrice) * 100)), fontSize: 9.5, alignment: "right" as const },
    { text: formatCents(item.amount), fontSize: 9.5, alignment: "right" as const },
  ]);
  return {
    table: { headerRows: 1, widths: ["*", 50, 90, 90], body: [head, ...rows] },
    layout: { hLineWidth: (index: number) => (index === 1 ? 1 : 0.5), vLineWidth: () => 0, hLineColor: () => LINE, paddingTop: () => 6, paddingBottom: () => 6 },
    margin: [0, 6, 0, 8],
  };
}

function authorization(input: InvoicePdfInput): Content {
  const { voucher, qrUrl } = input;
  return {
    columns: [
      { qr: qrUrl, fit: 100, eccLevel: "M", width: 110 },
      {
        stack: [
          { text: `C.A.E. N° ${voucher.cae}`, bold: true, fontSize: 12 },
          { text: `Fecha Vto.: ${formatDay(voucher.caeExpiry)}`, fontSize: CAE_DUE_DATE_SIZE, margin: [0, 4, 0, 0] },
          { text: "Comprobante autorizado por ARCA", fontSize: 9, color: MUTED, margin: [0, 8, 0, 0] },
          { text: "Verificar en ARCA", fontSize: 9, link: qrUrl, decoration: "underline", color: "#0e7490", margin: [0, 2, 0, 0] },
        ],
        margin: [12, 10, 0, 0],
      },
    ],
    unbreakable: true,
  };
}

/** The voucher as a document: what ARCA authorized, its CAE and the QR ARCA's norms ask for. */
export function invoiceDefinition(input: InvoicePdfInput): DocumentDefinition {
  const { data } = input;
  const language = data.language;
  const currency = currencyCode(data.currency);
  return {
    pageSize: "A4",
    pageMargins: [48, 48, 48, 60],
    info: { title: `Factura E ${voucherNumber(data.pointOfSale, input.voucher.number)}`, author: input.issuer.name ?? "JARVIS", creator: "J.A.R.V.I.S" },
    defaultStyle: { font: "Inter", fontSize: 10, color: INK },
    footer: () => ({ text: "Representación generada por JARVIS con los datos que ARCA autorizó.", fontSize: 7.5, color: MUTED, margin: [48, 24, 48, 0] }),
    content: [
      ...(input.environment === "test" ? [{ text: "HOMOLOGACIÓN — SIN VALIDEZ FISCAL", bold: true, fontSize: 13, color: ALERT, alignment: "center" as const, margin: [0, 0, 0, 10] as [number, number, number, number] }] : []),
      header(input),
      rule(),
      facts([
        [label("client", language), data.client.name],
        [label("address", language), data.client.address],
        [label("country", language), data.client.countryName],
        [label("taxId", language), data.client.taxId],
        [label("countryTaxId", language), data.client.countryTaxId],
      ]),
      facts([
        [label("exportType", language), label("services", language)],
        [label("period", language), data.period],
        [label("paymentTerms", language), data.paymentTerms],
        [label("paymentDate", language), formatDay(data.paymentDate)],
        [label("currency", language), currency],
        [label("rate", language), data.exchangeRateDate ? `${data.exchangeRate} (${formatDay(data.exchangeRateDate)})` : data.exchangeRate],
      ]),
      items(data),
      { text: `${label("total", language)} ${currency} ${formatCents(invoiceTotal(data))}`, bold: true, fontSize: 14, alignment: "right", margin: [0, 4, 0, 12] },
      ...(data.observations ? [{ text: `${label("observations", language)}: ${data.observations}`, fontSize: 9, color: MUTED, margin: [0, 0, 0, 10] as [number, number, number, number] }] : []),
      rule([0, 6, 0, 10]),
      authorization(input),
    ],
  };
}

export async function renderInvoicePdf(input: InvoicePdfInput): Promise<Buffer> {
  return renderDefinition(invoiceDefinition(input));
}
