import type { Card } from "@jarvis/contracts";
import type { VideoTimeline } from "@jarvis/video";
import { lazy, Suspense, useEffect, useState } from "react";
import { SaveLink } from "../transfers/SaveLink.js";

type VideoCardData = Extract<Card, { kind: "video" }>;

const VideoPreview = lazy(() => import("./VideoPreview.js"));
const POLL_MS = 4000;
const WORKING = new Set<VideoCardData["status"]>(["queued", "voice", "render", "verify"]);

const CHANNEL = { whatsapp: "WhatsApp", email: "mail" } as const;

const STATUS: Record<VideoCardData["status"], string> = {
  queued: "En cola",
  voice: "Grabando la voz",
  render: "Animando y renderizando",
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

/** Opens the system share sheet with the MP4; answers an error to show, or null when it worked or was cancelled. */
async function share(card: VideoCardData): Promise<string | null> {
  const file = card.files.light ?? card.files.full;
  if (!file) return null;
  try {
    const response = await fetch(`/api/attachments/${file.attachmentId}`);
    if (!response.ok) return "No pude preparar el video para compartir. Probá de nuevo.";
    const shared = new File([await response.blob()], `${card.title}.mp4`, { type: "video/mp4" });
    if (!navigator.canShare?.({ files: [shared] })) {
      window.open(`/api/attachments/${file.attachmentId}`, "_blank", "noopener");
      return null;
    }
    await navigator.share({ files: [shared], title: card.title });
    return null;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return null;
    return "No se abrió el menú para compartir. Bajalo con «Bajar» y mandalo desde ahí.";
  }
}

/** A video JARVIS is making: live progress, an animated preview while it renders, then the real MP4 to watch, download or share. */
export function VideoCard({ card: initial }: { card: VideoCardData }) {
  const [card, setCard] = useState(initial);
  const [timeline, setTimeline] = useState<VideoTimeline | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const working = WORKING.has(card.status);
  const awaitingSend = card.send?.status === "pending";

  useEffect(() => setCard(initial), [initial]);

  useEffect(() => {
    if (!working && !awaitingSend) return;
    const timer = setInterval(() => {
      fetch(`/api/videos/${card.videoId}`)
        .then((response) => (response.ok ? (response.json() as Promise<VideoCardData>) : undefined))
        .then((next) => next && next.version === card.version && setCard(next))
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [working, awaitingSend, card.videoId, card.version]);

  const openPreview = () => {
    setPreviewing(true);
    setPreviewFailed(false);
    fetch(`/api/videos/${card.videoId}/v/${card.version}/timeline`)
      .then((response) => (response.ok ? (response.json() as Promise<VideoTimeline>) : null))
      .then((next) => (next ? setTimeline(next) : setPreviewFailed(true)))
      .catch(() => setPreviewFailed(true));
  };

  const shareNow = async () => {
    setSharing(true);
    setProblem(null);
    setProblem(await share(card));
    setSharing(false);
  };

  const sendNow = async () => {
    setSending(true);
    setSendError(null);
    try {
      const response = await fetch(`/api/videos/${card.videoId}/send`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ version: card.version }) });
      const body = (await response.json()) as VideoCardData | { error?: string; card?: VideoCardData };
      if (response.ok) setCard(body as VideoCardData);
      else {
        const failure = body as { error?: string; card?: VideoCardData };
        setSendError(failure.error ?? "No se pudo enviar.");
        if (failure.card) setCard(failure.card);
      }
    } catch {
      setSendError("No se pudo enviar. Probá de nuevo.");
    } finally {
      setSending(false);
    }
  };

  const { full, light, thumbnail, srt } = card.files;
  const send = card.send;
  const retry = send?.status === "failed";
  const vertical = card.format === "vertical";
  return (
    <section className="card card-video" aria-label="Video">
      <p className="card-kicker">Video · versión {card.version}</p>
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
      {card.status === "ready" && full ? (
        <video
          className="video-player"
          data-vertical={vertical}
          src={`/api/videos/${card.videoId}/v/${card.version}/watch`}
          poster={thumbnail ? `/api/attachments/${thumbnail}` : undefined}
          controls
          playsInline
          preload="metadata"
          onError={() => setProblem("No pude cargar el video acá. Probá bajarlo con «Bajar».")}
        />
      ) : previewing ? (
        <div className="video-player" data-vertical={vertical}>
          {timeline ? (
            <Suspense fallback={<p className="card-meta">Cargando vista previa…</p>}>
              <VideoPreview timeline={timeline} />
            </Suspense>
          ) : previewFailed ? (
            <p className="card-meta">
              No pude cargar la vista previa.{" "}
              <button type="button" className="row-link" onClick={openPreview}>
                Reintentar
              </button>
            </p>
          ) : (
            <p className="card-meta">Cargando vista previa…</p>
          )}
        </div>
      ) : null}
      {send && (
        <div className="video-send">
          <p className="card-meta">
            Para {send.recipient} por {CHANNEL[send.channel]}
            {send.text ? ` · «${send.text}»` : " · sin texto"}
          </p>
          {retry ? (
            <button type="button" className="button primary" disabled={card.status !== "ready" || sending} onClick={() => void sendNow()}>
              {sending ? "Enviando…" : "Reintentar envío"}
            </button>
          ) : (
            <p className="card-status" data-status={send.status === "pending" ? "running" : "sent"}>
              {send.status === "pending" ? (card.status === "ready" ? "Enviando…" : "Se manda solo cuando esté listo") : send.status === "queued" ? "Enviado: sale en unos segundos" : "Enviado"}
            </p>
          )}
          {(sendError ?? (send.status === "failed" ? send.error : undefined)) && <p className="card-meta">{sendError ?? send.error}</p>}
        </div>
      )}
      {problem && (
        <p className="card-meta" role="alert">
          {problem}
        </p>
      )}
      <div className="card-actions">
        {working && !previewing && (card.status === "render" || card.status === "verify") && (
          <button type="button" className="button" onClick={openPreview}>
            Ver vista previa
          </button>
        )}
        {card.status === "ready" && full && (
          <>
            <button type="button" className="button primary" disabled={sharing} onClick={() => void shareNow()}>
              {sharing ? "Preparando…" : "Compartir"}
            </button>
            <SaveLink className="button" url={`/api/attachments/${full.attachmentId}`} name="video" size={full.size}>
              Bajar ({megabytes(full.size)})
            </SaveLink>
            {light && (
              <SaveLink className="button quiet" url={`/api/attachments/${light.attachmentId}`} name="video" size={light.size}>
                Liviano ({megabytes(light.size)})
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
