import type { Card } from "@jarvis/contracts";
import { useEffect, useRef, useState } from "react";
import { useDialogFocus } from "../hooks.js";
import { formatSize } from "../transfers/api.js";
import { saveFromUrl } from "../transfers/save.js";

type AttachmentData = Extract<Card, { kind: "attachment" }>;

const attachmentUrl = (card: AttachmentData) => `/api/attachments/${card.attachmentId}`;
const baseName = (name: string) => name.replace(/\.[^.]+$/, "");
const extensionOf = (card: AttachmentData) => (card.name.includes(".") ? card.name.split(".").pop()! : card.mediaType.split("/").pop() ?? "").replace("svg+xml", "svg").toUpperCase();

/** An SVG that comes right after the PNG made from it folds into that PNG's card. */
export function foldVectors(cards: readonly Card[]): { card: Card; vector?: AttachmentData }[] {
  const taken = new Set<number>();
  const folded: { card: Card; vector?: AttachmentData }[] = [];
  cards.forEach((card, index) => {
    if (taken.has(index)) return;
    if (card.kind === "attachment" && card.mediaType === "image/png") {
      const match = cards.findIndex((other, at) => at !== index && !taken.has(at) && other.kind === "attachment" && other.mediaType === "image/svg+xml" && baseName(other.name) === baseName(card.name));
      if (match >= 0) {
        taken.add(match);
        folded.push({ card, vector: cards[match] as AttachmentData });
        return;
      }
    }
    folded.push({ card });
  });
  return folded;
}

function SaveButton({ file, primary }: { file: AttachmentData; primary?: boolean }) {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const click = () => {
    setState("busy");
    void saveFromUrl(attachmentUrl(file), file.name, file.mediaType).then((done) => setState(done ? "idle" : "failed"));
  };
  return (
    <button type="button" className={primary ? "button primary" : "button"} disabled={state === "busy"} onClick={click}>
      {state === "failed" ? `No se pudo bajar el ${extensionOf(file)}` : `Descargar ${extensionOf(file)}`}
    </button>
  );
}

function Viewer({ image, vector, onClose }: { image: AttachmentData; vector?: AttachmentData; onClose(): void }) {
  const dialog = useRef<HTMLDivElement>(null);
  useDialogFocus(dialog);
  useEffect(() => {
    const close = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  return (
    <div ref={dialog} className="transfer-viewer" role="dialog" aria-modal="true" aria-label={image.name} tabIndex={-1}>
      <header className="transfer-viewer-head">
        <div className="transfer-viewer-title">
          <strong>{image.name}</strong>
          <span>{formatSize(image.size)}</span>
        </div>
        <div className="transfer-viewer-tools">
          <button type="button" className="glass-button glass" aria-label="Cerrar" onClick={onClose}>
            <svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20">
              <path fill="currentColor" d="m6.4 5 5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4 6.4 5Z" />
            </svg>
          </button>
        </div>
      </header>
      <div className="transfer-viewer-stage" onClick={onClose}>
        <img src={attachmentUrl(image)} alt={image.name} draggable={false} />
      </div>
      <div className="transfer-viewer-actions">
        <div className="transfer-buttons">
          <SaveButton file={image} primary />
          {vector && <SaveButton file={vector} />}
        </div>
      </div>
    </div>
  );
}

/** A PDF in the chat opens in a full-screen reader of the app, with its own save button. */
export function PdfOpen({ card }: { card: AttachmentData }) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  useDialogFocus(dialog, open);
  return (
    <>
      <button type="button" className="tone-pill block-action" onClick={() => setOpen(true)}>
        Abrir
      </button>
      {open && (
        <div ref={dialog} className="transfer-viewer" role="dialog" aria-modal="true" aria-label={card.name} tabIndex={-1}>
          <header className="transfer-viewer-head">
            <div className="transfer-viewer-title">
              <strong>{card.name}</strong>
              <span>{formatSize(card.size)}</span>
            </div>
            <div className="transfer-viewer-tools">
              <button type="button" className="glass-button glass" aria-label="Cerrar" onClick={() => setOpen(false)}>
                <svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20">
                  <path fill="currentColor" d="m6.4 5 5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4 6.4 5Z" />
                </svg>
              </button>
            </div>
          </header>
          <div className="transfer-viewer-stage">
            <iframe className="transfer-pdf" src={attachmentUrl(card)} title={card.name} />
          </div>
          <div className="transfer-viewer-actions">
            <div className="transfer-buttons">
              <SaveButton file={card} primary />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** An image in the chat: shown whole, opened larger in the same chat at full quality, saved from its own buttons. */
export function ImageAttachment({ card, vector }: { card: AttachmentData; vector?: AttachmentData }) {
  const [open, setOpen] = useState(false);
  return (
    <figure className="image-card surface">
      <button type="button" className="image-open" aria-label={`Ver ${card.name} en grande`} onClick={() => setOpen(true)}>
        <img src={attachmentUrl(card)} alt={card.name} loading="lazy" />
      </button>
      <div className="image-buttons">
        <SaveButton file={card} />
        {vector && <SaveButton file={vector} />}
      </div>
      {open && <Viewer image={card} vector={vector} onClose={() => setOpen(false)} />}
    </figure>
  );
}
