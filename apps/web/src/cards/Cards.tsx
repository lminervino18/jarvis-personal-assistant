import type { Card, TaskCardAction } from "@jarvis/contracts";
import { useState } from "react";
import { formatDateTime, safeHref } from "../format.js";
import type { CardActions } from "./actions.js";
import { QrCode } from "./QrCode.js";
import { YoutubeCard } from "./YoutubeCard.js";
import { ChartCard } from "./ChartCard.js";
import { AppCard } from "./AppCard.js";
import { VideoCard } from "./VideoCard.js";
import { EditCard } from "./EditCard.js";
import { DownloadCard } from "./DownloadCard.js";
import { MediaChoiceCard } from "./MediaChoiceCard.js";
import { PersonChoiceCard } from "./PersonChoiceCard.js";
import { DocumentCard } from "./DocumentCard.js";
import { formatSize } from "../transfers/api.js";
import { InvoiceCard } from "./InvoiceCard.js";
import { PlaceCard } from "./PlaceCard.js";
import { ProductCard } from "./ProductCard.js";

type Of<K extends Card["kind"]> = Extract<Card, { kind: K }>;

const reminderStatus: Record<Of<"reminder">["status"], string> = {
  scheduled: "Programado",
  fired: "Sonó",
  cancelled: "Cancelado",
  missed: "Se pasó",
};

const integrationStatus: Record<Of<"integration">["status"], string> = {
  connected: "Conectado",
  disconnected: "Desconectado",
  needs_action: "Requiere acción",
  error: "Con problemas",
  disabled: "Desactivado",
};

export const providerNames: Record<Of<"integration">["provider"], string> = {
  claude: "Claude",
  gmail: "Gmail",
  whatsapp: "WhatsApp",
  calendar: "Calendario",
  reminders: "Recordatorios",
  youtube: "YouTube",
  push: "Notificaciones",
  voice: "Voz",
  agents: "Agentes",
  github: "GitHub",
  vercel: "Vercel",
  drive: "Google Drive",
};

function ExternalLink({ href, children }: { href: string | undefined; children: string }) {
  const safe = safeHref(href);
  if (!safe) return null;
  const external = !safe.startsWith("/");
  return (
    <a className="button" href={safe} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
      {children}
    </a>
  );
}

/** A pending action as a line in the chat: the owner answers "ok", or says what to change, by text or voice. */
function ReminderCard({ card }: { card: Of<"reminder"> }) {
  return (
    <section className="card" aria-label="Recordatorio">
      <p className="card-kicker">Recordatorio</p>
      <h3 className="card-title">{card.text}</h3>
      <p className="card-meta">
        {formatDateTime(card.dueAt, card.timezone)} · {reminderStatus[card.status]}
      </p>
    </section>
  );
}

function EventCard({ card }: { card: Of<"event"> }) {
  return (
    <section className="card" aria-label="Evento">
      <p className="card-kicker">Evento</p>
      <h3 className="card-title">{card.title}</h3>
      <p className="card-meta">
        {formatDateTime(card.start, card.timezone)}
        {card.end ? ` – ${formatDateTime(card.end, card.timezone)}` : ""}
      </p>
      {card.location && <p className="card-meta">{card.location}</p>}
    </section>
  );
}

function SourcesCard({ card }: { card: Of<"sources"> }) {
  return (
    <section className="card" aria-label="Fuentes">
      <p className="card-kicker">Fuentes</p>
      <ul className="card-sources">
        {card.items.map((item, index) => {
          const href = safeHref(item.url);
          return (
            <li key={`${item.title}:${index}`}>
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {item.title}
                </a>
              ) : (
                <span>{item.title}</span>
              )}
              <span className="card-meta">{[item.source, item.date].filter(Boolean).join(" · ")}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function IntegrationCard({ card }: { card: Of<"integration"> }) {
  return (
    <section className="card" aria-label={`Conexión: ${providerNames[card.provider]}`}>
      <p className="card-kicker">{providerNames[card.provider]}</p>
      <p>{card.message}</p>
      <p className="card-status" data-status={card.status}>
        {integrationStatus[card.status]}
        {card.account ? ` · ${card.account}` : ""}
      </p>
      {safeHref(card.actionUrl) && (
        <div className="card-actions">
          <ExternalLink href={card.actionUrl}>{card.actionLabel ?? "Abrir"}</ExternalLink>
        </div>
      )}
    </section>
  );
}

function PairingCard({ card }: { card: Of<"pairing"> }) {
  const expired = Date.parse(card.expiresAt) <= Date.now();
  const image = card.qr?.startsWith("data:image/") ? card.qr : null;
  const label = "Código QR para vincular WhatsApp";
  return (
    <section className="card" aria-label="Vincular WhatsApp">
      <p className="card-kicker">WhatsApp</p>
      <p>
        {card.code
          ? "Te llegó una notificación de WhatsApp: abrila y escribí este código."
          : "Vinculá tu cuenta desde WhatsApp, en Dispositivos vinculados."}
      </p>
      {!expired && image && <img className="card-qr" src={image} alt={label} />}
      {!expired && !image && card.qr && <QrCode value={card.qr} label={label} />}
      {!expired && card.code && (
        <p className="card-code" aria-label="Código de vinculación">
          {card.code}
        </p>
      )}
      <p className="card-status" data-status={expired ? "expired" : "pending"}>
        {expired ? "Venció. Pedí uno nuevo." : `Vence ${formatDateTime(card.expiresAt)}`}
      </p>
    </section>
  );
}

function PushPermissionCard({ card, actions }: { card: Of<"push_permission">; actions: CardActions }) {
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const enable = async () => {
    setBusy(true);
    const result = await actions.enablePush();
    setBusy(false);
    setMessage(result.ok ? "Listo, te aviso." : result.message);
  };
  return (
    <section className="card" aria-label="Notificaciones">
      <p className="card-kicker">Notificaciones</p>
      <p>{card.reason}</p>
      {message && (
        <p className="card-status" role="status">
          {message}
        </p>
      )}
      <div className="card-actions">
        <button type="button" className="button primary" disabled={busy} onClick={() => void enable()}>
          Activar notificaciones
        </button>
      </div>
    </section>
  );
}

const taskStatus: Record<Of<"task">["status"], string> = {
  queued: "En cola",
  running: "Trabajando",
  awaiting_owner: "Te necesita",
  ready: "Lista para revisar",
  accepted: "Aceptada",
  failed: "Falló",
  cancelled: "Cancelada",
};

const taskPhase: Record<NonNullable<Of<"task">["phase"]>, string> = {
  plan: "planificación",
  execute: "ejecución",
  review: "revisión",
};

const blockerLabel: Record<NonNullable<Of<"task">["blocker"]>["kind"], string> = {
  question: "Pregunta",
  approval: "Pide tu aprobación",
  review_limit: "No pasó la revisión",
  budget: "Sin presupuesto",
  usage_limit: "Límite de uso de Claude",
  error: "Error",
};

const publishStep: Record<string, string> = {
  verify: "verificando",
  prepare: "preparando",
  apply: "aplicando el cambio",
  checks: "chequeo completo",
  commit: "creando el commit",
  push: "subiendo a GitHub",
  deploy: "desplegando",
  github: "conectando con GitHub",
  clone: "clonando el repositorio",
  repository: "creando el repositorio",
  pull_request: "abriendo el PR",
};

function publicationLine(publication: NonNullable<Of<"task">["publication"]>): string {
  switch (publication.status) {
    case "queued":
      return "Publicación en cola";
    case "running":
      return `Publicando${publication.step ? ` · ${publishStep[publication.step] ?? publication.step}` : ""}`;
    case "published":
      return publication.url ? "Publicado" : `Publicado en producción${publication.commit ? ` · commit ${publication.commit.slice(0, 7)}` : ""}`;
    case "failed":
      return `No se publicó${publication.message ? `: ${publication.message}` : ""}`;
  }
}

type TaskButton = { action: TaskCardAction; label: string; primary?: boolean };

/**
 * Tasks publish on their own once reviewed, so a task shows its state and nothing to tap, except an
 * external action an agent asks permission for (only a tap may approve it) and a publication to retry.
 */
export function taskActionsFor(card: Of<"task">): TaskButton[] {
  if (card.archived) return [];
  if (card.blocker?.kind === "approval") {
    return [
      { action: "approve", label: "Aprobar", primary: true },
      { action: "reject", label: "Rechazar" },
    ];
  }
  if (card.status !== "accepted" || card.publication?.status !== "failed") return [];
  if (card.build) return [{ action: "publish", label: "Reintentar publicación", primary: true }];
  if (card.target?.kind === "new") return [{ action: "ship_new", label: "Reintentar publicación", primary: true }];
  if (card.target) return [{ action: "ship_pr", label: "Reintentar como PR", primary: true }];
  return [];
}

function TaskCard({ card, actions }: { card: Of<"task">; actions: CardActions }) {
  const [sent, setSent] = useState<string | null>(null);
  const status = card.paused && (card.status === "queued" || card.status === "running") ? "En pausa" : taskStatus[card.status];
  const phase = card.phase && (card.status === "queued" || card.status === "running") ? ` · ${taskPhase[card.phase]}` : "";
  const buttons = taskActionsFor(card);
  const act = (action: TaskCardAction) => {
    setSent(`${card.updatedAt}:${action}`);
    actions.taskAction(card.taskId, action, action === "approve" || action === "reject" ? card.blocker?.approvalId : undefined);
  };
  const pending = sent?.startsWith(`${card.updatedAt}:`);
  return (
    <section className="card card-task" aria-label={`Tarea ${card.ref}: ${card.title}`}>
      <p className="card-kicker">Tarea #{card.ref}</p>
      <h3 className="card-title">{card.title}</h3>
      <p className="card-status" data-status={card.status} role="status">
        {status}
        {phase}
        {card.iteration > 0 ? ` · iteración ${card.iteration}` : ""}
      </p>
      {card.blocker && (
        <div className="card-blocker">
          <p className="card-kicker">{blockerLabel[card.blocker.kind]}</p>
          <p>{card.blocker.message}</p>
        </div>
      )}
      {card.summary && <p>{card.summary}</p>}
      {card.review && (
        <p className="card-meta">
          Revisión independiente: {card.review.passed} de {card.review.total} criterios con evidencia
        </p>
      )}
      {card.deliverables && card.deliverables.length > 0 && (
        <ul className="card-sources">
          {card.deliverables.map((item) => (
            <li key={item.path}>
              <a href={`/api/tasks/${card.ref}/files?path=${encodeURIComponent(item.path)}`} target="_blank" rel="noopener noreferrer">
                {item.path}
              </a>
              <span className="card-meta">{item.description}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="card-meta">
        Consumo del plan ≈ USD {card.costUsd.toFixed(2)} de {card.budgetUsd.toFixed(2)}
        {card.iteration > 0 && (
          <>
            {" · "}
            <a href={`/api/tasks/${card.ref}/diff`} target="_blank" rel="noopener noreferrer">
              ver cambios
            </a>
          </>
        )}
      </p>
      {card.target && <p className="card-meta">{card.target.kind === "github" ? `Repositorio ${card.target.repo}` : `Proyecto nuevo «${card.target.name}»`}</p>}
      {card.publication && (
        <p className="card-status" data-status={card.publication.status === "failed" ? "failed" : card.publication.status === "published" ? "accepted" : "running"} role="status">
          {publicationLine(card.publication)}
          {card.publication.url && (
            <>
              {" · "}
              <a href={safeHref(card.publication.url) ?? undefined} target="_blank" rel="noopener noreferrer">
                {card.publication.url.replace(/^https:\/\//, "")}
              </a>
            </>
          )}
        </p>
      )}
      {buttons.length > 0 && !pending && (
        <div className="card-actions">
          {buttons.map((button) => (
            <button key={button.action} type="button" className={button.primary ? "button primary" : "button"} onClick={() => act(button.action)}>
              {button.label}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function fileKind(card: Of<"attachment">): string {
  const extension = card.name.includes(".") ? card.name.split(".").pop() : undefined;
  return (extension ?? card.mediaType.split("/").pop() ?? "archivo").toUpperCase().slice(0, 5);
}

function FileActions({ url, name }: { url: string; name: string }) {
  return (
    <span className="file-actions">
      <a className="tone-pill block-action" href={url} target="_blank" rel="noopener noreferrer">
        Abrir
      </a>
      <a className="tone-pill block-action" href={url} download={name}>
        Descargar
      </a>
    </span>
  );
}

function FileCaption({ card, url }: { card: Of<"attachment">; url: string }) {
  return (
    <div className="file-caption">
      <span className="file-name">{card.name}</span>
      <span className="card-meta">
        {fileKind(card)} · {formatSize(card.size)}
      </span>
      <FileActions url={url} name={card.name} />
    </div>
  );
}

/** A file in the chat: images and videos show themselves, audio gets a player that never starts alone, and every other file says what it is and how big. */
function AttachmentView({ card }: { card: Of<"attachment"> }) {
  const url = `/api/attachments/${card.attachmentId}`;
  if (card.mediaType.startsWith("image/")) {
    return (
      <a className="card-attachment" href={url} target="_blank" rel="noopener noreferrer" aria-label={`Ver ${card.name}`}>
        <img src={url} alt={card.name} loading="lazy" />
      </a>
    );
  }
  if (card.mediaType.startsWith("video/")) {
    return (
      <figure className="file-card surface">
        <video src={url} controls playsInline preload="metadata" aria-label={card.name} />
        <FileCaption card={card} url={url} />
      </figure>
    );
  }
  if (card.mediaType.startsWith("audio/")) {
    return (
      <figure className="file-card surface">
        <audio src={url} controls preload="none" aria-label={card.name} />
        <FileCaption card={card} url={url} />
      </figure>
    );
  }
  return (
    <figure className="file-card surface">
      <div className="file-row">
        <span className="file-badge" aria-hidden="true">
          {fileKind(card)}
        </span>
        <FileCaption card={card} url={url} />
      </div>
    </figure>
  );
}

function LinkCard({ card }: { card: Of<"link"> }) {
  const href = safeHref(card.url);
  return (
    <section className="card" aria-label="Enlace">
      <h3 className="card-title">{href ? <a href={href} target="_blank" rel="noopener noreferrer">{card.title}</a> : card.title}</h3>
      {card.description && <p className="card-meta">{card.description}</p>}
    </section>
  );
}

const LONG_CELL = 24;

function TableCard({ card }: { card: Extract<Card, { kind: "table" }> }) {
  return (
    <section className="card card-table" aria-label={`Tabla: ${card.title}`}>
      <p className="card-kicker">Tabla</p>
      <h3 className="card-title">{card.title}</h3>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              {card.columns.map((column, i) => (
                <th key={i} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {card.rows.map((row, r) => (
              <tr key={r}>
                {card.columns.map((_, c) => (
                  <td key={c} className={(row[c] ?? "").length > LONG_CELL ? "long" : undefined}>
                    {row[c] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {card.note && <p className="card-meta">{card.note}</p>}
    </section>
  );
}

export function CardView({ card, actions }: { card: Card; actions: CardActions }) {
  switch (card.kind) {
    case "youtube":
      return <YoutubeCard card={card} actions={actions} />;
    case "reminder":
      return <ReminderCard card={card} />;
    case "event":
      return <EventCard card={card} />;
    case "sources":
      return <SourcesCard card={card} />;
    case "integration":
      return <IntegrationCard card={card} />;
    case "pairing":
      return <PairingCard card={card} />;
    case "push_permission":
      return <PushPermissionCard card={card} actions={actions} />;
    case "link":
      return <LinkCard card={card} />;
    case "task":
      return <TaskCard card={card} actions={actions} />;
    case "chart":
      return <ChartCard card={card} />;
    case "table":
      return <TableCard card={card} />;
    case "document":
      return <DocumentCard card={card} />;
    case "attachment":
      return <AttachmentView card={card} />;
    case "video":
      return <VideoCard card={card} />;
    case "edit":
      return <EditCard card={card} />;
    case "download":
      return <DownloadCard card={card} />;
    case "media_choice":
      return <MediaChoiceCard card={card} />;
    case "person_choice":
      return <PersonChoiceCard card={card} actions={actions} />;
    case "app":
      return <AppCard card={card} />;
    case "invoice":
      return <InvoiceCard card={card} actions={actions} />;
    case "place":
      return <PlaceCard card={card} />;
    case "product":
      return <ProductCard card={card} />;
  }
}
