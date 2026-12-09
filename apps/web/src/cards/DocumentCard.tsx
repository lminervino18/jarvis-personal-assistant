import type { Card } from "@jarvis/contracts";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Markdown } from "../conversation/markdown.js";
import { useDialogFocus } from "../hooks.js";

type DocumentData = Extract<Card, { kind: "document" }>;

const COPIED_MS = 2000;
const PREVIEW_CHARS = 220;

const GLYPHS = {
  copy: "M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1Zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Zm0 16H8V7h11v14Z",
  check: "M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2Z",
  close: "M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6 10.6 12 5 6.4 6.4 5Z",
  open: "M14 4h6v6h-2V7.4l-6.3 6.3-1.4-1.4L16.6 6H14V4ZM5 6h6v2H6v10h10v-5h2v7H4V6h1Z",
};

function Glyph({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" width={18} height={18}>
      <path fill="currentColor" d={d} />
    </svg>
  );
}

/** Copies on a phone and a computer, also where the clipboard API is not allowed. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;opacity:0;top:0;left:0";
    document.body.append(area);
    area.contentEditable = "true";
    area.select();
    area.setSelectionRange(0, text.length);
    const done = document.execCommand("copy");
    area.remove();
    return done;
  }
}

function useCopy(text: string) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return { copied, copy: () => void copyText(text).then(setCopied) };
}

function Panel({ card, onClose }: { card: DocumentData; onClose(): void }) {
  const dialog = useRef<HTMLElement>(null);
  const { copied, copy } = useCopy(card.text);
  useDialogFocus(dialog);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        return onClose();
      }
      if (event.key !== "Tab" || !dialog.current) return;
      const focusable = [...dialog.current.querySelectorAll<HTMLElement>("button:not([tabindex='-1'])")];
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

  return createPortal(
    <div className="document-layer">
      <button type="button" className="document-scrim" aria-label="Cerrar el texto" tabIndex={-1} onClick={onClose} />
      <section ref={dialog} className="document-panel" role="dialog" aria-modal="true" aria-label={card.title} tabIndex={-1}>
        <header className="document-panel-header">
          <h3>{card.title}</h3>
          <div className="document-panel-actions">
            <button type="button" className="document-copy" data-on={copied} onClick={copy}>
              <Glyph d={copied ? GLYPHS.check : GLYPHS.copy} />
              {copied ? "Copiado" : "Copiar"}
            </button>
            <button type="button" className="document-close" aria-label="Cerrar" onClick={onClose}>
              <Glyph d={GLYPHS.close} />
            </button>
          </div>
        </header>
        <div className="document-panel-body">
          <Markdown text={card.text} />
        </div>
      </section>
    </div>,
    document.body,
  );
}

/** A text the owner asked for: a short card in the chat, and the whole text in a panel to read and copy. */
export function DocumentCard({ card }: { card: DocumentData }) {
  const [open, setOpen] = useState(false);
  const { copied, copy } = useCopy(card.text);
  const flat = card.text.replace(/^\s*(#{1,6}|>|[-*•]|\d+[.)])\s+/gm, "").replace(/[*_`]+/g, "").replace(/\s+/g, " ").trim();
  return (
    <section className="card card-document" aria-label={`Texto: ${card.title}`}>
      <p className="card-kicker">Texto</p>
      <h3 className="card-title">{card.title}</h3>
      <p className="document-preview">{flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS).trimEnd()}…` : flat}</p>
      <div className="document-actions">
        <button type="button" className="document-open" onClick={() => setOpen(true)}>
          <Glyph d={GLYPHS.open} />
          Abrir
        </button>
        <button type="button" className="document-copy" data-on={copied} onClick={copy}>
          <Glyph d={copied ? GLYPHS.check : GLYPHS.copy} />
          {copied ? "Copiado" : "Copiar"}
        </button>
      </div>
      {open && <Panel card={card} onClose={() => setOpen(false)} />}
    </section>
  );
}
