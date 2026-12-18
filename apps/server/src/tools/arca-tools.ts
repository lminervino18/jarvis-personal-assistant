import type { InvoiceCard, ToolFailure, ToolResult } from "@jarvis/contracts";
import { InvoiceService, type InvoiceOutcome } from "../arca/invoice-service.js";
import { formatCents, voucherNumber } from "../arca/invoice-pdf.js";
import { fail, ok } from "./envelope.js";
import { defineTool, type ToolContext } from "./types.js";

const SOURCE = { provider: "arca" };

const STATUS: Record<InvoiceCard["status"], string> = {
  previewed: "vista previa, esperando el OK del dueño",
  issuing: "emitiéndose",
  authorized: "autorizada por ARCA",
  rejected: "rechazada por ARCA",
  indeterminate: "sin resultado confirmado",
  conflict: "en conflicto: hay que armarla de nuevo",
};

const REFUSED = { not_found: "not_found", invalid: "invalid_input", upstream: "upstream_error" } as const;

const PREVIEW_NOTE =
  "La vista previa ya está en el chat. Decile en una línea que la revise y que la emitís cuando te dé el OK o toque «Emitir factura». No llames arca_invoice_issue hasta que el dueño apruebe esta vista previa en un mensaje posterior; si cambia un dato, volvé a llamar a arca_invoice_prepare con draftId.";
const ISSUE_NOTE =
  "La tarjeta ya muestra el resultado. Contalo en una línea: número y CAE, o el mensaje de ARCA. Si quedó sin resultado confirmado, no la reintentes por tu cuenta: solo si el dueño lo pide, y la misma llamada consulta a ARCA antes de enviar.";

function invoiceService(ctx: ToolContext): InvoiceService | ToolFailure {
  const invoicing = ctx.services.invoicing;
  if (!invoicing) return fail("disabled", "La facturación con ARCA no está disponible en este servidor.");
  if ("missing" in invoicing) return fail("not_connected", `La facturación con ARCA no está configurada. Falta: ${invoicing.missing.join(", ")} (los pasos están en docs/arca.md).`);
  return invoicing.service;
}

function view(card: InvoiceCard) {
  return {
    draftId: card.draftId,
    hash: card.hash,
    status: STATUS[card.status],
    environment: card.environment === "test" ? "homologación: no es una factura real" : "producción",
    ...(card.number ? { number: voucherNumber(card.pointOfSale, card.number) } : {}),
    client: card.client.name,
    country: card.country,
    concept: card.concept,
    ...(card.period ? { period: card.period } : {}),
    date: card.date,
    paymentDate: card.paymentDate,
    total: `${card.currency} ${formatCents(card.total)}`,
    exchangeRate: card.exchangeRate,
    ...(card.cae ? { cae: card.cae, caeDueDate: card.caeDueDate } : {}),
    ...(card.pdfUrl ? { pdfUrl: card.pdfUrl } : {}),
    ...(card.message ? { message: card.message } : {}),
  };
}

function answer(ctx: ToolContext, outcome: InvoiceOutcome, note?: string): ToolResult<unknown> {
  if (outcome.card) ctx.emitCard(outcome.card);
  if (outcome.refused) return fail(REFUSED[outcome.refused], outcome.message);
  return ok(SOURCE, outcome.card ? [view(outcome.card)] : [], { note: note ?? outcome.message });
}

export const arcaInvoicePrepare = defineTool({
  name: "arca_invoice_prepare",
  description:
    "Arma o corrige el borrador de una Factura E (exportación de servicios) en ARCA y muestra su vista previa. Toma por defecto los datos del cliente, el concepto, la moneda, la forma de pago y el idioma de la última factura autorizada a ese cliente, pero nunca el importe, el período ni las fechas. Si falta algo devuelve `missing`; si está completa trae la cotización de ARCA del día hábil anterior, valida todo y deja la tarjeta con «Emitir factura». No emite nada.",
  async execute(ctx, input) {
    const arca = invoiceService(ctx);
    if (!(arca instanceof InvoiceService)) return arca;
    const outcome = await arca.prepare(input, ctx.now(), ctx.turnId);
    switch (outcome.kind) {
      case "incomplete":
        return ok(SOURCE, [{ draftId: outcome.draft.id, status: "incompleta", missing: outcome.missing }], {
          note: "Pedile al dueño solo lo que falta, en una sola pregunta, y volvé a llamar con draftId y esos datos.",
        });
      case "invalid":
        return fail(outcome.upstream ? "upstream_error" : "invalid_input", outcome.draft ? `${outcome.message} (borrador ${outcome.draft.id}: corregilo con draftId)` : outcome.message);
      case "previewed":
        ctx.emitCard(outcome.card);
        return ok(SOURCE, [view(outcome.card)], { note: PREVIEW_NOTE });
    }
  },
});

export const arcaInvoiceIssue = defineTool({
  name: "arca_invoice_issue",
  description:
    "Emite en ARCA la Factura E de un borrador ya previsualizado, solo con el OK explícito del dueño a esa vista previa: pasá su draftId y su hash. Si los datos cambiaron después de la vista previa, se niega. Una factura sin resultado confirmado se consulta en ARCA antes de cualquier envío, así que nunca se duplica.",
  async execute(ctx, input) {
    if (ctx.security.ownerAuthored !== true) return fail("invalid_input", "Una factura solo se emite en un pedido escrito por el dueño, después de ver la vista previa.");
    const arca = invoiceService(ctx);
    if (!(arca instanceof InvoiceService)) return arca;
    if (arca.previewTurn(input.draftId) === ctx.turnId) {
      return fail("invalid_input", "La vista previa salió en este mismo turno: mostrásela al dueño y esperá su OK en un mensaje posterior. No se emitió nada.");
    }
    return answer(ctx, await arca.issue(input.draftId, input.hash, ctx.now()), ISSUE_NOTE);
  },
  canRetryFailure: () => true,
});

export const arcaInvoiceGet = defineTool({
  name: "arca_invoice_get",
  description:
    "Muestra una Factura E autorizada por su número en el punto de venta de JARVIS, con su CAE y el PDF. Si JARVIS no la tiene guardada la consulta en ARCA. Las facturas hechas en «Comprobantes en línea» están en otro punto de venta y no se pueden traer.",
  async execute(ctx, input) {
    const arca = invoiceService(ctx);
    if (!(arca instanceof InvoiceService)) return arca;
    return answer(ctx, await arca.get(input.number, ctx.now()));
  },
});

export const arcaInvoiceLast = defineTool({
  name: "arca_invoice_last",
  description: "Dice cuál es la última Factura E que ARCA autorizó en el punto de venta de JARVIS y la muestra.",
  async execute(ctx) {
    const arca = invoiceService(ctx);
    if (!(arca instanceof InvoiceService)) return arca;
    return answer(ctx, await arca.last(ctx.now()));
  },
});

export const arcaTools = [arcaInvoicePrepare, arcaInvoiceIssue, arcaInvoiceGet, arcaInvoiceLast];
