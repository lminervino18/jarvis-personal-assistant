import { memo, useDeferredValue, useEffect, useState } from "react";
import type { CardActions } from "../cards/actions.js";
import { CardView } from "../cards/Cards.js";
import { foldVectors } from "../cards/ImageAttachment.js";
import type { ThreadMessage } from "../conversation/thread.js";
import { LinkPreviews } from "../conversation/link-previews.js";
import { Markdown, plainText } from "../conversation/markdown.js";
import { copyText } from "./clipboard.js";
import { formatTime } from "../format.js";

const speakers = { user: "Vos", assistant: "J.A.R.V.IS", system: "Aviso" } as const;
const COPIED_MS = 2000;

function CopyMessage({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), COPIED_MS);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button type="button" className="message-copy" onClick={() => void copyText(plainText(text)).then((done) => setState(done ? "done" : "failed"))}>
      <span aria-live="polite">{state === "done" ? "Copiado" : state === "failed" ? "No se pudo copiar" : "Copiar"}</span>
    </button>
  );
}

export const MessageView = memo(function MessageView({ message, actions }: { message: ThreadMessage; actions: CardActions }) {
  const speaker = speakers[message.role];
  const shown = useDeferredValue(message.text);
  return (
    <li className={`message message-${message.role}`}>
      <article aria-label={speaker}>
        {message.text && message.role === "user" && (
          <p className="message-text">
            <span className="sr-only">{speaker}: </span>
            {message.text}
          </p>
        )}
        {message.text && message.role !== "user" && (
          <div className="message-text markdown">
            <span className="sr-only">{speaker}: </span>
            <Markdown text={message.streaming ? shown : message.text} streaming={message.streaming} tail={message.streaming ? <span className="cursor" aria-hidden="true" /> : null} />
          </div>
        )}
        {message.role === "assistant" && message.text && !message.streaming && <LinkPreviews text={message.text} />}
        {foldVectors(message.cards).map(({ card, vector }, index) => (
          <CardView key={`${card.kind}:${index}`} card={card} vector={vector} actions={actions} />
        ))}
        <footer className="message-meta">
          <time dateTime={message.at}>{formatTime(message.at)}</time>
          {message.streaming && <span> · Escribiendo…</span>}
          {message.interrupted && <span> · Interrumpido</span>}
          {message.unsent && <span className="unsent"> · No se envió</span>}
          {message.role === "assistant" && message.text && !message.streaming && <CopyMessage text={message.text} />}
        </footer>
      </article>
    </li>
  );
});
