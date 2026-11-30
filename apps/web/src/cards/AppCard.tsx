import type { Card } from "@jarvis/contracts";
import { useEffect, useState } from "react";
import { safeHref } from "../format.js";

type AppCardData = Extract<Card, { kind: "app" }>;

const POLL_MS = 4000;
const WORKING = new Set<AppCardData["status"]>(["queued", "building", "built", "deploying", "stopping"]);

const STATUS: Record<AppCardData["status"], string> = {
  queued: "En cola",
  building: "Construyéndose",
  built: "Lista, publicándose",
  deploying: "Publicándose",
  live: "Andando",
  failed: "No se pudo terminar",
  stopping: "Dándose de baja",
  stopped: "Dada de baja",
};

/** How far along the app is, from the builder's steps and the publishing stages. */
export function appProgress(card: AppCardData): number {
  if (card.status === "built") return 0.9;
  if (card.status === "deploying") return 0.95;
  if (card.status !== "building") return 0.04;
  const done = card.steps.filter((step) => step.status === "completed").length;
  return card.steps.length > 0 ? Math.max(0.08, (done / card.steps.length) * 0.85) : 0.08;
}

/** A web app JARVIS builds: live progress with the builder's steps, then the link to open it. */
export function AppCard({ card: initial }: { card: AppCardData }) {
  const [card, setCard] = useState(initial);
  const working = WORKING.has(card.status) || Boolean(card.pendingChanges);

  useEffect(() => setCard(initial), [initial]);

  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => {
      fetch(`/api/apps/${card.appId}`)
        .then((response) => (response.ok ? (response.json() as Promise<AppCardData>) : undefined))
        .then((next) => next && setCard(next))
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [working, card.appId]);

  const busy = WORKING.has(card.status);
  const url = safeHref(card.url);
  const done = card.steps.filter((step) => step.status === "completed").length;
  return (
    <section className="card card-app" aria-label="App">
      <p className="card-kicker">App a medida</p>
      <h3 className="card-title">{card.title}</h3>
      <p className="card-status" data-status={card.status} role="status">
        {STATUS[card.status]}
        {card.status === "building" && card.steps.length > 0 ? ` · ${done} de ${card.steps.length} pasos` : ""}
      </p>
      {busy && card.status !== "stopping" && (
        <div className="video-progress" aria-hidden="true">
          <div style={{ width: `${appProgress(card) * 100}%` }} />
        </div>
      )}
      {busy && card.activity && <p className="card-meta">{card.activity}</p>}
      {card.status === "building" && card.steps.length > 0 && (
        <ol className="app-steps">
          {card.steps.map((step, index) => (
            <li key={index} data-status={step.status}>
              {step.text}
            </li>
          ))}
        </ol>
      )}
      {card.status === "live" && url && (
        <div className="card-actions">
          <a className="button primary" href={url} target="_blank" rel="noopener noreferrer">
            Abrir
          </a>
          {card.links.map((link) => {
            const href = safeHref(link.url);
            return href ? (
              <a key={link.url} className="button" href={href} target="_blank" rel="noopener noreferrer">
                {link.label}
              </a>
            ) : null;
          })}
        </div>
      )}
      {card.status === "live" && card.summary && <p className="card-meta app-summary">{card.summary}</p>}
      {card.status === "failed" && card.error && <p className="card-meta">{card.error}</p>}
      {card.pendingChanges && card.status !== "stopped" && <p className="card-meta">Hay cambios pedidos: salen en la próxima versión.</p>}
      {card.status === "stopped" && <p className="card-meta">El link ya no anda; quedó archivada como recuerdo.</p>}
    </section>
  );
}
