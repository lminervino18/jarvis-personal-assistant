import type { Card } from "@jarvis/contracts";
import { Fragment, useState } from "react";
import { safeHref } from "../format.js";
import type { CardActions } from "./actions.js";

type InvoiceData = Extract<Card, { kind: "invoice" }>;

const STATUS: Record<InvoiceData["status"], { label: string; tone: string }> = {
  previewed: { label: "Vista previa", tone: "cyan" },
  issuing: { label: "Emitiendo…", tone: "blue" },
  authorized: { label: "Autorizada", tone: "green" },
  rejected: { label: "Rechazada", tone: "red" },
  indeterminate: { label: "Sin confirmar", tone: "orange" },
  conflict: { label: "En conflicto", tone: "red" },
};

const LANGUAGES: Record<InvoiceData["language"], string> = { es: "Español", en: "Inglés", pt: "Portugués" };

/** Cents of a currency as people read them, for instance «USD 1.500,00». */
export function formatMoney(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat("es-AR", { style: "currency", currency, currencyDisplay: "code" }).format(cents / 100);
  } catch {
    return `${currency} ${(cents / 100).toFixed(2)}`;
  }
}

function formatDay(day: string): string {
  const [year, month, date] = day.split("-");
  return `${date}/${month}/${year}`;
}

function voucherNumber(pointOfSale: number, number: number): string {
  return `${String(pointOfSale).padStart(5, "0")}-${String(number).padStart(8, "0")}`;
}

function Fields({ rows }: { rows: [string, string | undefined][] }) {
  return (
    <dl className="invoice-fields">
      {rows
        .filter((row): row is [string, string] => Boolean(row[1]))
        .map(([name, value]) => (
          <Fragment key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </Fragment>
        ))}
    </dl>
  );
}

function IssueButton({ card, actions }: { card: InvoiceData; actions: CardActions }) {
  const [sent, setSent] = useState<string | null>(null);
  const version = `${card.hash}:${card.updatedAt}`;
  const recovering = card.status === "indeterminate";
  if (card.status !== "previewed" && !recovering) return null;
  const issue = () => {
    if (actions.issueInvoice(card.draftId, card.hash)) setSent(version);
  };
  return (
    <div className="invoice-issue">
      <button type="button" className="button primary" disabled={sent === version} onClick={issue}>
        {sent === version ? "Emitiendo…" : recovering ? "Consultar a ARCA" : "Emitir factura"}
      </button>
      <p className="invoice-hint">
        {recovering ? "Primero se fija si ya quedó emitida: no se duplica." : "Se emite en ARCA con estos datos exactos. Si cambia algo, sale otra vista previa."}
      </p>
    </div>
  );
}

/** A Factura E: the preview with every field and the button that issues exactly it, then ARCA's answer. */
export function InvoiceCard({ card, actions }: { card: InvoiceData; actions: CardActions }) {
  const status = STATUS[card.status];
  const pdf = card.status === "authorized" ? safeHref(card.pdfUrl) : null;
  return (
    <section className="card invoice-card surface" data-tone={status.tone} aria-label={`Factura E para ${card.client.name}`}>
      {card.environment === "test" && (
        <p className="invoice-banner" role="note">
          HOMOLOGACIÓN — no es una factura real
        </p>
      )}
      <header className="invoice-head">
        <div>
          <p className="card-kicker">Factura E · Exportación de servicios</p>
          <h3 className="card-title">{card.client.name}</h3>
        </div>
        <span className="invoice-status" role="status">
          {status.label}
        </span>
      </header>
      <p className="invoice-total">{formatMoney(card.total, card.currency)}</p>
      <Fields
        rows={[
          ["Número", card.number ? voucherNumber(card.pointOfSale, card.number) : `Punto de venta ${card.pointOfSale}, se asigna al emitir`],
          ["Emisor", `CUIT ${card.issuerTaxId}`],
          ["Domicilio", card.client.address],
          ["País", card.country],
          ["ID fiscal", card.client.taxId],
          ["CUIT país", card.client.countryTaxId],
          ["Concepto", card.concept],
          ["Período", card.period],
          ["Fecha", formatDay(card.date)],
          ["Fecha de pago", formatDay(card.paymentDate)],
          ["Forma de pago", card.paymentTerms],
          ["Cotización", card.currency === "ARS" ? undefined : `${card.currency} 1 = ARS ${card.exchangeRate}${card.exchangeRateDate ? ` (ARCA, ${formatDay(card.exchangeRateDate)})` : ""}`],
          ["Idioma", LANGUAGES[card.language]],
        ]}
      />
      <ul className="invoice-items" aria-label="Ítems">
        {card.items.map((item, index) => (
          <li key={index}>
            <span>{item.description}</span>
            <strong>{formatMoney(item.amount, card.currency)}</strong>
            <small>
              {item.quantity} × {item.unitPrice}
            </small>
          </li>
        ))}
      </ul>
      {card.status === "authorized" && card.cae && (
        <Fields
          rows={[
            ["CAE", card.cae],
            ["Vence", card.caeDueDate ? formatDay(card.caeDueDate) : undefined],
          ]}
        />
      )}
      {card.message && <p className="invoice-message">{card.message}</p>}
      <IssueButton card={card} actions={actions} />
      {pdf && (
        <div className="card-actions">
          <a className="button primary" href={pdf} target="_blank" rel="noopener noreferrer">
            Ver PDF
          </a>
        </div>
      )}
    </section>
  );
}
