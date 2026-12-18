import type { Card } from "@jarvis/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CardActions } from "./actions.js";
import { appProgress } from "./AppCard.js";
import { CardView } from "./Cards.js";
import { formatMoney } from "./InvoiceCard.js";
import { personPick } from "./PersonChoiceCard.js";
import { playerStatusLabel } from "./youtube-api.js";

const actions: CardActions = {
  registerPlayer: () => () => {},
  reportPlayer: () => {},
  enablePush: async () => ({ ok: true }),
  say: () => {},
  taskAction: () => {},
  issueInvoice: () => true,
};

const render = (card: Card) => renderToStaticMarkup(<CardView card={card} actions={actions} />);

const future = new Date(Date.now() + 3_600_000).toISOString();
const past = new Date(Date.now() - 3_600_000).toISOString();

describe("cards", () => {
  it("shows reminder and event times in the card's zone", () => {
    const reminder = render({ kind: "reminder", reminderId: "r", text: "Llamar al médico", dueAt: "2026-10-24T17:30:00.000Z", timezone: "America/Argentina/Buenos_Aires", status: "scheduled" });
    expect(reminder).toContain("Llamar al médico");
    expect(reminder).toContain("14:30");
    expect(reminder).toContain("Programado");
    const event = render({ kind: "event", eventId: "e", title: "Reunión", start: "2026-10-24T17:30:00.000Z", end: "2026-10-24T18:30:00.000Z", timezone: "America/Argentina/Buenos_Aires", location: "Oficina" });
    expect(event).toContain("Reunión");
    expect(event).toContain("Oficina");
  });

  it("renders sources as safe external links and drops unsafe urls", () => {
    const html = render({ kind: "sources", items: [{ title: "Nota", url: "https://example.com/n", source: "Ejemplo" }, { title: "Rara", url: "https://example.com/x", source: "Ejemplo" }] });
    expect(html).toContain('href="https://example.com/n"');
    expect(html).toContain('rel="noopener noreferrer"');
    const unsafe = render({ kind: "integration", provider: "gmail", status: "needs_action", message: "Reconectá Gmail", actionUrl: "javascript:alert(1)", actionLabel: "Reconectar" });
    expect(unsafe).not.toContain("javascript:");
    expect(unsafe).toContain("Gmail");
  });

  it("renders an integration action for same-site paths", () => {
    const html = render({ kind: "integration", provider: "reminders", status: "connected", message: "Todo en orden", actionUrl: "/api/x", actionLabel: "Ver" });
    expect(html).toContain('href="/api/x"');
    expect(html).toContain("Recordatorios");
  });

  it("renders the pairing code, a QR drawn locally from the raw payload, and an image QR as is", () => {
    const html = render({ kind: "pairing", provider: "whatsapp", code: "ABCD-1234", qr: "2@ficticio,AbCdEf,ZyXwVu,1", expiresAt: future });
    expect(html).toContain("ABCD-1234");
    expect(html).toContain("<svg");
    expect(html).not.toContain("ficticio");
    const withImage = render({ kind: "pairing", provider: "whatsapp", qr: "data:image/png;base64,AAAA", expiresAt: future });
    expect(withImage).toContain("<img");
  });

  it("hides the pairing material once it expired", () => {
    const html = render({ kind: "pairing", provider: "whatsapp", code: "ABCD-1234", qr: "2@ficticio,AbCdEf,ZyXwVu,1", expiresAt: past });
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("ABCD-1234");
    expect(html).toContain("Venció");
  });

  it("renders the notification card with its button and a link card", () => {
    expect(render({ kind: "push_permission", reason: "Para avisarte de recordatorios" })).toContain("Activar notificaciones");
    expect(render({ kind: "link", url: "https://example.com", title: "Sitio", description: "Descripción" })).toContain("Sitio");
  });

  it("starts the YouTube card as loading and never as playing", () => {
    const html = render({ kind: "youtube", requestId: "q", videoId: "dQw4w9WgXcQ", title: "Canción", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", autoplay: true });
    expect(html).toContain("Cargando el reproductor");
    expect(html).not.toContain("Reproduciendo");
    expect(html).toContain("Abrir en YouTube");
  });
});

describe("youtube card when playback is blocked", () => {
  it("always offers a visible link to open the video on YouTube", () => {
    const html = render({
      kind: "youtube",
      requestId: "r1",
      videoId: "dQw4w9WgXcQ",
      title: "Video de ejemplo",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      autoplay: true,
    });
    expect(html).toContain('href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"');
    expect(html).toContain("Abrir en YouTube");
    expect(playerStatusLabel("blocked")).toMatch(/Tocá reproducir/);
  });

  it("offers to ship a task on a repository or a new project and links the result", () => {
    const base = {
      kind: "task" as const,
      taskId: "3f0c6f53-9a0e-4c4e-9a43-2e0a8a5f1b10",
      ref: 8,
      title: "Agregar login",
      phase: null,
      paused: false,
      iteration: 1,
      costUsd: 0.3,
      budgetUsd: 5,
      updatedAt: "2026-11-25T15:00:00.000Z",
    };
    const repo = render({ ...base, status: "ready", target: { kind: "github", repo: "owner/app", base: "main" } });
    expect(repo).toContain("Repositorio owner/app");
    expect(repo).not.toContain("<button");

    const failed = render({ ...base, status: "accepted", target: { kind: "new", name: "mi-app" }, publication: { status: "failed", message: "Vercel falló" } });
    expect(failed).toContain("Reintentar publicación");

    const shipped = render({
      ...base,
      status: "accepted",
      target: { kind: "new", name: "mi-app" },
      publication: { status: "published", url: "https://mi-app.example.test" },
    });
    expect(shipped).toContain('href="https://mi-app.example.test/"');
    expect(shipped).not.toContain("<button");
  });

  it("shows a task's state, review evidence and only the actions that fit it", () => {
    const base = {
      kind: "task" as const,
      taskId: "3f0c6f53-9a0e-4c4e-9a43-2e0a8a5f1b10",
      ref: 7,
      title: "Corregir el descuento",
      phase: null,
      paused: false,
      iteration: 2,
      costUsd: 0.42,
      budgetUsd: 5,
      updatedAt: "2026-11-20T15:00:00.000Z",
    };
    const ready = render({
      ...base,
      status: "ready",
      summary: "Corregí la fórmula.",
      review: { verdict: "approve", passed: 4, total: 4 },
      deliverables: [{ path: "CHANGES.md", description: "resumen" }],
    });
    expect(ready).toContain("Tarea #7");
    expect(ready).toContain("Lista para revisar");
    expect(ready).toContain("4 de 4 criterios");
    expect(ready).toContain("/api/tasks/7/files?path=CHANGES.md");
    expect(ready).not.toContain("<button");

    const approval = render({
      ...base,
      status: "awaiting_owner",
      phase: "execute",
      blocker: { kind: "approval", message: "Desplegar a staging", approvalId: "8e1f2a7c-1b2c-4d3e-8f90-123456789abc" },
    });
    expect(approval).toContain("Pide tu aprobación");
    expect(approval).toContain("Desplegar a staging");
    expect(approval).toContain("Aprobar");

    const running = render({ ...base, status: "running", phase: "review" });
    expect(running).toContain("Trabajando · revisión");
    expect(running).not.toContain("<button");
    const publishing = render({ ...base, status: "accepted", build: true, publication: { status: "running", step: "checks" } });
    expect(publishing).toContain("Publicando · chequeo completo");
    const published = render({ ...base, status: "accepted", build: true, publication: { status: "published", commit: "abc1234def56" } });
    expect(published).toContain("Publicado en producción · commit abc1234");
    const failedBuild = render({ ...base, status: "accepted", build: true, publication: { status: "failed", step: "checks", message: "No pasó los tests" } });
    expect(failedBuild).toContain("No se publicó: No pasó los tests");
    expect(failedBuild).toContain("Reintentar publicación");
  });

  it("renders a table with every column even when a row is short, and a chart container", () => {
    const table = render({ kind: "table", title: "Tareas", columns: ["#", "Estado", "Nota"], rows: [["1", "Lista"]] });
    expect(table).toContain("<th scope=\"col\">Estado</th>");
    expect(table.match(/<td>/g)).toHaveLength(3);
    const chart = render({ kind: "chart", title: "Avance", chart: "progress", labels: ["#1"], series: [{ name: "Avance", values: [60] }], unit: "%" });
    expect(chart).toContain("Gráfico: Avance");
    expect(chart).toContain("Avance: 60");
  });
});

describe("person choice card", () => {
  it("lists who the owner may mean and turns a pick into what the owner would say", () => {
    const card = {
      kind: "person_choice" as const,
      query: "lu",
      options: [
        { chatId: "5491100000001@s.whatsapp.net", name: "Lu Gómez", detail: "+5491100000001 · hablaron ayer" },
        { chatId: "99887766@lid", name: "Lucía", detail: "nunca hablaron por privado · escribe en «Fútbol jueves»" },
      ],
    };
    const html = renderToStaticMarkup(<CardView card={card} actions={actions} />);
    expect(html).toContain("¿Cuál lu?");
    expect(html).toContain("hablaron ayer");
    expect(html.match(/Es esta/g)).toHaveLength(2);
    expect(personPick(card.options[0]!)).toBe("Es Lu Gómez (+5491100000001).");
    expect(personPick(card.options[1]!)).toBe("Es Lucía (99887766@lid).");
  });
});

describe("app card", () => {
  type AppData = Extract<Card, { kind: "app" }>;
  const app = (over: Partial<AppData>): AppData => ({ kind: "app", appId: 3, title: "Cumple de Juli", status: "building", steps: [], links: [], updatedAt: "2026-11-30T12:00:00.000Z", ...over });

  it("shows the builder's steps while the app is built", () => {
    const html = render(app({ activity: "Escribiendo el cambio…", steps: [{ text: "Armar la galería", status: "completed" }, { text: "Probar", status: "in_progress" }] }));
    expect(html).toContain("Construyéndose · 1 de 2 pasos");
    expect(html).toContain("Escribiendo el cambio…");
    expect(html).toContain('data-status="in_progress"');
    expect(html).not.toContain("Abrir");
  });

  it("offers the link and the role links once it is live", () => {
    const html = render(app({ status: "live", url: "https://p.example.test/a/abc/", links: [{ label: "Panel", url: "https://p.example.test/a/abc/panel" }], summary: "Una galería." }));
    expect(html).toContain('href="https://p.example.test/a/abc/"');
    expect(html).toContain(">Panel</a>");
    expect(html).toContain("Una galería.");
  });

  it("says it was archived when taken down", () => {
    expect(render(app({ status: "stopped" }))).toContain("quedó archivada como recuerdo");
  });

  it("moves the progress bar with the steps", () => {
    expect(appProgress(app({ steps: [{ text: "a", status: "completed" }, { text: "b", status: "pending" }] }))).toBeCloseTo(0.425);
    expect(appProgress(app({ status: "deploying" }))).toBe(0.95);
  });
});

describe("document card", () => {
  it("shows a short preview with open and copy, and keeps the text out of the chat", () => {
    const text = `Hola Juan,\n\n${"Te escribo por la reunión del jueves. ".repeat(20)}`;
    const html = render({ kind: "document", title: "Mail para Juan", text });
    expect(html).toContain("Mail para Juan");
    expect(html).toContain("Abrir");
    expect(html).toContain("Copiar");
    expect(html).toContain("…");
    expect(html).not.toContain(text.slice(0, 600));
  });
});

describe("download card", () => {
  const download = (extra: Partial<Extract<Card, { kind: "download" }>>): Card => ({
    kind: "download",
    jobId: "6f0c2a5e-8d1b-4c3a-9e2f-1a2b3c4d5e6f",
    site: "X",
    url: "https://x.com/someone/status/42",
    format: "iphone",
    status: "running",
    progress: 0.4,
    ...extra,
  });

  it("shows the link and its progress while it downloads", () => {
    const html = render(download({}));
    expect(html).toContain("Descarga · X · para el iPhone");
    expect(html).toContain("x.com/someone/status/42");
    expect(html).toContain("Bajando · 40 %");
  });

  it("names the file and opens Archivos once it is there", () => {
    const html = render(download({ status: "done", progress: 1, file: { transferId: "7f0c2a5e-8d1b-4c3a-9e2f-1a2b3c4d5e6f", name: "Clip.mp4", size: 12 * 1048576 } }));
    expect(html).toContain("Clip.mp4");
    expect(html).toContain("Lista en Archivos · 12 MB");
    expect(html).toContain('href="/transferencias"');
  });

  it("says why it failed in the owner's words", () => {
    expect(render(download({ status: "failed", progress: 0, error: "El video es privado o pide iniciar sesión." }))).toContain("El video es privado o pide iniciar sesión.");
  });
});

describe("invoice card", () => {
  const invoice = (overrides: Partial<Extract<Card, { kind: "invoice" }>> = {}): Card => ({
    kind: "invoice",
    draftId: "55555555-5555-4555-8555-555555555555",
    hash: "a".repeat(64),
    status: "previewed",
    environment: "test",
    issuerTaxId: "20111111112",
    pointOfSale: 5,
    client: { name: "Socio Virtual LLC", address: "100 Main St, Miami", taxId: "12-3456789" },
    country: "ESTADOS UNIDOS",
    concept: "Servicios de desarrollo de software",
    period: "noviembre 2026",
    date: "2026-12-18",
    paymentDate: "2026-12-18",
    paymentTerms: "Transferencia bancaria",
    language: "en",
    currency: "USD",
    exchangeRate: "1050.5",
    exchangeRateDate: "2026-12-17",
    items: [{ description: "Servicios de desarrollo de software — noviembre 2026", quantity: "1", unitPrice: "1500.00", amount: 150000 }],
    total: 150000,
    updatedAt: "2026-12-18T15:00:00.000Z",
    ...overrides,
  });

  it("shows every field of the preview, the test banner and the button bound to it", () => {
    const html = render(invoice());
    expect(html).toContain("HOMOLOGACIÓN — no es una factura real");
    for (const text of ["Socio Virtual LLC", "100 Main St, Miami", "ESTADOS UNIDOS", "12-3456789", "noviembre 2026", "18/12/2026", "Transferencia bancaria", "USD 1 = ARS 1050.5 (ARCA, 17/12/2026)", "Inglés", "CUIT 20111111112", "Vista previa"]) {
      expect(html).toContain(text);
    }
    expect(html).toContain(formatMoney(150000, "USD"));
    expect(html).toContain("Emitir factura");
    expect(html).not.toContain("Ver PDF");
  });

  it("shows the authorized voucher with its CAE and PDF, without a button to issue it again", () => {
    const html = render(invoice({ status: "authorized", environment: "production", number: 12, cae: "76123456789012", caeDueDate: "2026-12-28", pdfUrl: "/api/invoices/55555555-5555-4555-8555-555555555555/pdf" }));
    expect(html).not.toContain("HOMOLOGACIÓN");
    expect(html).toContain("00005-00000012");
    expect(html).toContain("76123456789012");
    expect(html).toContain("28/12/2026");
    expect(html).toContain('href="/api/invoices/55555555-5555-4555-8555-555555555555/pdf"');
    expect(html).not.toContain("Emitir factura");
  });

  it("shows ARCA's words when rejected and offers to ask ARCA when the outcome is unknown", () => {
    const rejected = render(invoice({ status: "rejected", message: "ARCA la rechazó: 2053: La cotización no es la del día hábil anterior." }));
    expect(rejected).toContain("Rechazada");
    expect(rejected).toContain("2053: La cotización");
    expect(rejected).not.toContain("Emitir factura");
    const unknown = render(invoice({ status: "indeterminate", message: "Sin resultado confirmado: ARCA tardó demasiado en contestar." }));
    expect(unknown).toContain("Consultar a ARCA");
    expect(unknown).toContain("no se duplica");
  });
});
