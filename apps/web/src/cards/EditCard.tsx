import type { Card } from "@jarvis/contracts";
import { useEffect, useState } from "react";

type EditCardData = Extract<Card, { kind: "edit" }>;

const POLL_MS = 5000;
const WORKING = new Set<EditCardData["status"]>(["queued", "analyze", "plan", "prepare", "render", "verify"]);

const STATUS: Record<EditCardData["status"], string> = {
  queued: "En cola",
  analyze: "Mirando el material",
  plan: "Armando el corte",
  prepare: "Preparando clips y sonido",
  render: "Renderizando",
  verify: "Revisando el resultado",
  ready: "Listo",
  failed: "No se pudo terminar",
  cancelled: "Reemplazado por una versión nueva",
};

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1048576).toLocaleString("es-AR", { maximumFractionDigits: 1 })} MB`;
}

/** A video JARVIS edits from raw files: live progress, then a light copy to watch and the original-quality file through Transferencias. */
export function EditCard({ card: initial }: { card: EditCardData }) {
  const [card, setCard] = useState(initial);
  const [downloading, setDownloading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const working = WORKING.has(card.status);

  useEffect(() => setCard(initial), [initial]);

  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => {
      fetch(`/api/edits/${card.editId}`)
        .then((response) => (response.ok ? (response.json() as Promise<EditCardData>) : undefined))
        .then((next) => next && next.version === card.version && setCard(next))
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [working, card.editId, card.version]);

  const download = async () => {
    setDownloading(true);
    setProblem(null);
    try {
      const response = await fetch(`/api/edits/${card.editId}/download`, { method: "POST" });
      if (!response.ok) throw new Error("download");
      const { url } = (await response.json()) as { url: string };
      const link = document.createElement("a");
      link.href = url;
      link.download = "";
      link.click();
    } catch {
      setProblem("No pude preparar la descarga. Probá de nuevo.");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <section className="card card-video" aria-label="Video editado">
      <p className="card-kicker">Video editado · versión {card.version}</p>
      <h3 className="card-title">{card.title}</h3>
      <p className="card-status" data-status={card.status} role="status">
        {STATUS[card.status]}
        {card.status === "ready" && card.durationMs ? ` · ${duration(card.durationMs)}` : ""}
        {working ? ` · ${Math.round(card.progress * 100)} %` : ""}
      </p>
      {working && (
        <div className="video-progress" aria-hidden="true">
          <div style={{ width: `${Math.max(4, card.progress * 100)}%` }} />
        </div>
      )}
      {card.error && card.status === "failed" && <p className="card-meta">{card.error}</p>}
      {card.status === "ready" && card.preview && (
        <video
          className="video-player"
          data-vertical={card.portrait}
          src={`/api/attachments/${card.preview}`}
          poster={card.thumbnail ? `/api/attachments/${card.thumbnail}` : undefined}
          controls
          playsInline
          preload="metadata"
          onError={() => setProblem("No pude cargar la vista previa. Bajalo con «Descargar».")}
        />
      )}
      {card.status === "ready" && card.warnings.length > 0 && (
        <ul className="card-meta edit-notes">
          {card.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {problem && (
        <p className="card-meta" role="alert">
          {problem}
        </p>
      )}
      {card.status === "ready" && (
        <div className="card-actions">
          <button type="button" className="button primary" disabled={downloading} onClick={() => void download()}>
            {downloading ? "Preparando…" : `Descargar${card.size ? ` (${megabytes(card.size)})` : ""}`}
          </button>
        </div>
      )}
    </section>
  );
}
