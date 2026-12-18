import type { Card } from "@jarvis/contracts";
import { useEffect, useState } from "react";

type DownloadCardData = Extract<Card, { kind: "download" }>;

const POLL_MS = 4000;
const WORKING = new Set<DownloadCardData["status"]>(["queued", "running"]);
const FORMATS: Record<DownloadCardData["format"], string> = { iphone: "para el iPhone", max: "en máxima calidad", mp3: "en MP3", m4a: "en M4A" };

function megabytes(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toLocaleString("es-AR", { maximumFractionDigits: 1 })} GB` : `${Math.max(1, Math.round(bytes / 1048576))} MB`;
}

function shortLink(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/, "");
}

function statusText(card: DownloadCardData): string {
  if (card.status === "queued" && card.retryAt) {
    const at = new Date(card.retryAt).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
    return `El sitio la frenó; la reintento a las ${at}`;
  }
  if (card.status === "queued") return "En cola";
  if (card.status === "running") return `${card.stage ?? "Bajando"} · ${Math.round(card.progress * 100)} %`;
  if (card.status === "done") return card.file ? "Lista en Archivos" : "Lista; ya no está en Archivos";
  if (card.status === "cancelled") return "Cancelada";
  return card.error ?? "No se pudo bajar";
}

/** A download from a link the owner sent: live progress, then the file waiting in Archivos. */
export function DownloadCard({ card: initial }: { card: DownloadCardData }) {
  const [card, setCard] = useState(initial);
  const working = WORKING.has(card.status);

  useEffect(() => setCard(initial), [initial]);

  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => {
      fetch(`/api/transfers/downloads/${card.jobId}`)
        .then((response) => (response.ok ? (response.json() as Promise<DownloadCardData>) : undefined))
        .then((next) => next && next.jobId === card.jobId && setCard(next))
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [working, card.jobId]);

  return (
    <section className="card" aria-label={`Descarga de ${card.site}`}>
      <p className="card-kicker">
        Descarga · {card.site} · {FORMATS[card.format]}
      </p>
      <h3 className="card-title">{card.file?.name ?? shortLink(card.url)}</h3>
      <p className="card-status" data-status={card.status} role="status">
        {statusText(card)}
        {card.status === "done" && card.file ? ` · ${megabytes(card.file.size)}` : ""}
      </p>
      {working && (
        <div className="video-progress" aria-hidden="true">
          <div style={{ width: `${Math.max(4, card.progress * 100)}%` }} />
        </div>
      )}
      {card.status === "done" && card.file && (
        <div className="card-actions">
          <a className="button primary" href="/transferencias">
            Abrir Archivos
          </a>
        </div>
      )}
    </section>
  );
}
