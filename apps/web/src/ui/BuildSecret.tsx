import { useState } from "react";
import type { BuildChatMessage } from "@jarvis/contracts";

/** The secret requests the owner has not answered yet: asked after his last message. */
export function openSecrets(messages: BuildChatMessage[]): BuildChatMessage[] {
  const lastOwner = messages.findLastIndex((message) => message.role === "owner");
  return messages.slice(lastOwner + 1).filter((message) => message.role === "assistant" && message.secret !== undefined);
}

const SLOTS: Record<string, { label: string; provider: string; missing: string }> = {
  "azure-token": {
    label: "Token de Azure DevOps",
    provider: "Azure",
    missing: "Faltan la organización y los números de pipeline de Azure: pasáselos a la sesión o cargalos en Configuración › Gastos.",
  },
  "vercel-token": {
    label: "Token de Vercel",
    provider: "Vercel",
    missing: "El servidor no tiene activado el cifrado de cuentas.",
  },
  "vultr-key": {
    label: "Clave de API de Vultr",
    provider: "Vultr",
    missing: "El servidor no tiene activado el cifrado de claves.",
  },
  "cloudflare-token": {
    label: "Token de Cloudflare R2",
    provider: "Cloudflare",
    missing: "Falta el Account ID de Cloudflare: pasáselo a la sesión o cargalo en Configuración › Gastos.",
  },
};

type State = "idle" | "busy" | "invalid" | "unavailable" | "missing" | "failed" | "sent";

/** A masked field for a secret the agent asked for: it goes straight to the server and never into the chat. */
export function SecretRequest({ message, sessionId, online }: { message: BuildChatMessage; sessionId: string | undefined; online: boolean }) {
  const [value, setValue] = useState("");
  const [state, setState] = useState<State>("idle");
  const slot = message.secret ?? "";
  const info = SLOTS[slot] ?? { label: "Secreto", provider: "El proveedor", missing: "Falta terminar de configurar este destino en el servidor." };
  const send = async () => {
    setState("busy");
    const response = await fetch("/api/build/secret", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, messageId: message.id, value: value.trim() }),
    }).catch(() => undefined);
    setValue("");
    if (response?.ok) return setState("sent");
    setState(response?.status === 400 ? "invalid" : response?.status === 502 ? "unavailable" : response?.status === 503 ? "missing" : "failed");
  };
  if (state === "sent") return <p className="build-options-hint">Guardado en el servidor. No lo vuelvo a mostrar.</p>;
  return (
    <form
      className="spend-connect build-secret"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <input type="password" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-label={info.label} placeholder={`Pegá acá: ${info.label}`} value={value} onChange={(event) => setValue(event.target.value)} />
      <div className="spend-actions">
        <button type="submit" className="tone-pill" data-tone="green" disabled={!online || state === "busy" || value.trim().length < 8}>
          {state === "busy" ? "Guardando…" : "Guardar en el servidor"}
        </button>
      </div>
      <p className="build-options-hint">Va directo al servidor, cifrado. No queda en el chat ni lo ve la sesión.</p>
      {state === "invalid" && <p className="spend-warning" role="alert">{info.provider} no aceptó ese valor. Revisá que esté completo y con los permisos pedidos.</p>}
      {state === "unavailable" && <p className="spend-warning" role="alert">No pude hablar con {info.provider}. Probá de nuevo en un rato.</p>}
      {state === "missing" && <p className="spend-warning" role="alert">{info.missing}</p>}
      {state === "failed" && <p className="spend-warning" role="alert">No se pudo guardar. Probá de nuevo.</p>}
    </form>
  );
}
