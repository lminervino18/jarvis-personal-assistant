import type { Card } from "@jarvis/contracts";
import { useEffect, useState } from "react";
import { SaveLink } from "../transfers/SaveLink.js";

type StudioCardData = Extract<Card, { kind: "studio" }>;

const POLL_MS = 4000;
const WORKING = new Set<StudioCardData["status"]>(["queued", "planning", "voice", "render", "mix", "verify"]);

const STATUS: Record<StudioCardData["status"], string> = {
  queued: "En cola",
  planning: "Escribiendo el guion",
  draft: "Guion listo: espera tu visto bueno",
  voice: "Grabando la voz",
  render: "Animando las escenas",
  mix: "Mezclando el sonido",
  verify: "Revisando el resultado",
  ready: "Listo",
  failed: "No se pudo terminar",
  cancelled: "Reemplazado por una versión nueva",
};

function seconds(ms: number): string {
  return `${(ms / 1000).toLocaleString("es-AR", { maximumFractionDigits: 1 })} s`;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1048576).toLocaleString("es-AR", { maximumFractionDigits: 1 })} MB`;
}

/** A video of the studio: live progress and scenes while it is made, then the MP4 to watch or download. */
export function StudioCard({ card: initial }: { card: StudioCardData }) {
  const [card, setCard] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const working = WORKING.has(card.status);

  useEffect(() => setCard(initial), [initial]);

  useEffect(() => {
    if (!working && card.status !== "draft") return;
    const timer = setInterval(() => {
      fetch(`/api/studio/${card.studioId}`)
        .then((response) => (response.ok ? (response.json() as Promise<StudioCardData>) : undefined))
        .then((next) => next && next.version === card.version && setCard(next))
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [working, card.status, card.studioId, card.version]);

  const act = async (action: "cancel" | "retry" | "approve") => {
    setProblem(null);
    try {
      const response = await fetch(`/api/studio/${card.studioId}/${action}?version=${card.version}`, { method: "POST" });
      const body = (await response.json()) as StudioCardData | { error?: string; card?: StudioCardData };
      if (response.ok) setCard(body as StudioCardData);
      else {
        const failure = body as { error?: string; card?: StudioCardData };
        setProblem(failure.error ?? "No se pudo.");
        if (failure.card) setCard(failure.card);
      }
    } catch {
      setProblem("No se pudo. Probá de nuevo.");
    }
  };

  const { full, light, thumbnail, srt, size } = card.files;
  return (
    <section className="card card-video" aria-label="Video del estudio">
      <p className="card-kicker">Estudio · versión {card.version}</p>
      <h3 className="card-title">{card.title}</h3>
      <p className="card-status" data-status={card.status} role="status">
        {card.held ? "Para revisar: no pasó su propia revisión" : STATUS[card.status]}
        {card.status === "ready" && card.durationMs ? ` · ${seconds(card.durationMs)}` : ""}
        {working ? ` · ${Math.round(card.progress * 100)} %` : ""}
      </p>
      {working && (
        <div className="video-progress" aria-hidden="true">
          <div style={{ width: `${Math.max(4, card.progress * 100)}%` }} />
        </div>
      )}
      {card.error && card.status === "failed" && <p className="card-meta">{card.error}</p>}
      {card.scenes.length > 0 && (
        <ol className="card-meta">
          {card.scenes.map((scene) => (
            <li key={scene.id}>
              {scene.name} · {seconds(scene.durationMs)}
              {scene.reused ? " · sin cambios" : ""}
            </li>
          ))}
        </ol>
      )}
      {card.status === "ready" && full && (
        <video
          className="video-player"
          data-vertical={card.format === "vertical"}
          src={`/api/attachments/${full}`}
          poster={thumbnail ? `/api/attachments/${thumbnail}` : undefined}
          controls
          playsInline
          preload="metadata"
          onError={() => setProblem("No pude cargar el video acá. Probá bajarlo con «Bajar».")}
        />
      )}
      {card.notes.map((note) => (
        <p key={note} className="card-meta">
          {note}
        </p>
      ))}
      {problem && (
        <p className="card-meta" role="alert">
          {problem}
        </p>
      )}
      <div className="card-actions">
        {card.held && (
          <button type="button" className="button" onClick={() => void act("approve")}>
            Aprobar igual
          </button>
        )}
        {card.status === "draft" && (
          <button type="button" className="button primary" onClick={() => void act("approve")}>
            Aprobar y renderizar
          </button>
        )}
        {working && (
          <button type="button" className="button" onClick={() => void act("cancel")}>
            Cancelar
          </button>
        )}
        {(card.status === "failed" || card.status === "cancelled") && (
          <button type="button" className="button primary" onClick={() => void act("retry")}>
            Reintentar
          </button>
        )}
        {card.status === "ready" && full && (
          <>
            <SaveLink className="button primary" url={`/api/attachments/${full}`} name="video" size={size}>
              Bajar{size ? ` (${megabytes(size)})` : ""}
            </SaveLink>
            {light && (
              <SaveLink className="button quiet" url={`/api/attachments/${light}`} name="video">
                Liviano
              </SaveLink>
            )}
            {srt && (
              <SaveLink className="button quiet" url={`/api/attachments/${srt}`} name={`${card.title}.srt`}>
                Subtítulos
              </SaveLink>
            )}
          </>
        )}
      </div>
    </section>
  );
}
