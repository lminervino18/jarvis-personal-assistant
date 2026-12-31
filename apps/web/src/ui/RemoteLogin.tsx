import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Core } from "../core/Core.js";

const QUIET = () => ({ input: 0, output: 0 });
const FRAME_MS = 700;

interface Login {
  id: string;
  site: string;
  reason: string;
  status: "pending" | "open" | "done" | "cancelled" | "expired";
}

type KeyName = "Enter" | "Tab" | "Backspace" | "Escape" | "ArrowDown" | "ArrowUp";
const KEYS: { key: KeyName; label: string }[] = [
  { key: "Tab", label: "Tab" },
  { key: "Enter", label: "Enter" },
  { key: "Backspace", label: "Borrar" },
  { key: "ArrowDown", label: "Bajar" },
];

/** Which login a path asks for: `/login-remoto/<id>`. */
export function loginRoute(pathname: string): string | undefined {
  return pathname.match(/^\/login-remoto\/([a-f0-9]{24})\/?$/)?.[1];
}

const call = (path: string, init?: RequestInit) => fetch(`/api/browser/logins/${path}`, { credentials: "same-origin", ...init }).catch(() => undefined);

/** The page where the owner logs into a site for the agents: he sees the browser they will use and taps or types in it. */
export function RemoteLogin({ id }: { id: string }) {
  const [login, setLogin] = useState<Login | "missing" | "locked" | "loading">("loading");
  const [tick, setTick] = useState(0);
  const [text, setText] = useState("");
  const picture = useRef<HTMLImageElement>(null);
  const status = typeof login === "object" ? login.status : undefined;

  useEffect(() => {
    void (async () => {
      const response = await call(id);
      if (response?.status === 401) return setLogin("locked");
      if (!response?.ok) return setLogin("missing");
      const found = (await response.json()) as Login;
      setLogin(found);
      if (found.status === "pending") await call(`${id}/open`, { method: "POST" });
    })();
  }, [id]);

  useEffect(() => {
    if (status !== "pending" && status !== "open") return;
    const timer = setInterval(() => {
      setTick((value) => value + 1);
      void call(id).then(async (response) => {
        if (!response?.ok) return;
        const fresh = (await response.json()) as Login;
        setLogin((current) => (typeof current === "object" && current.status !== fresh.status ? { ...current, status: fresh.status } : current));
      });
    }, FRAME_MS);
    return () => clearInterval(timer);
  }, [status, id]);

  const send = (event: object) => call(`${id}/events`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(event) });
  const finish = async (type: "done" | "cancel") => {
    await send({ type });
    setLogin((current) => (typeof current === "object" ? { ...current, status: type === "done" ? "done" : "cancelled" } : current));
  };
  const click = (event: MouseEvent<HTMLImageElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    void send({ type: "click", x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height });
  };
  const type = () => {
    if (!text) return;
    void send({ type: "text", text });
    setText("");
  };

  if (typeof login === "string") {
    const words = { loading: "Abriendo el navegador…", missing: "Este pedido ya no existe.", locked: "Entrá primero a JARVIS y volvé a abrir este link." }[login];
    return (
      <main className="public-page">
        <div className="public-card">
          <Core state="idle" label="Jarvis" getLevels={QUIET} />
          <h1>{login === "loading" ? "Un momento" : "No se pudo abrir"}</h1>
          <p>{words}</p>
        </div>
      </main>
    );
  }
  if (login.status === "done" || login.status === "cancelled" || login.status === "expired") {
    const closing = { done: "Listo, la sesión quedó guardada. Los agentes ya pueden seguir con la búsqueda.", cancelled: "Lo cancelaste: los agentes siguen sin esa cuenta.", expired: "Pasó mucho tiempo sin actividad y se cerró." }[login.status];
    return (
      <main className="public-page">
        <div className="public-card">
          <Core state="idle" label="Jarvis" getLevels={QUIET} />
          <h1>{login.site}</h1>
          <p>{closing}</p>
        </div>
      </main>
    );
  }
  return (
    <main className="public-page remote-login">
      <div className="remote-login-card">
        <h1>Entrá a {login.site}</h1>
        <p>{login.reason || "Los agentes necesitan esta sesión para seguir."} Iniciá sesión acá, como en cualquier página: la contraseña la escribís vos y no pasa por ningún agente.</p>
        <img ref={picture} className="remote-login-view" src={`/api/browser/logins/${id}/frame?t=${tick}`} alt={`Navegador en ${login.site}`} onClick={click} draggable={false} />
        <div className="remote-login-row">
          <input
            className="remote-login-input"
            value={text}
            placeholder="Escribí acá y tocá Enviar"
            autoComplete="off"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && type()}
          />
          <button type="button" className="button" disabled={!text} onClick={type}>
            Enviar
          </button>
        </div>
        <div className="remote-login-row">
          {KEYS.map((item) => (
            <button key={item.key} type="button" className="button quiet" onClick={() => void send({ type: "key", key: item.key })}>
              {item.label}
            </button>
          ))}
          <button type="button" className="button quiet" onClick={() => void send({ type: "scroll", dy: -500 })}>
            Subir
          </button>
        </div>
        <div className="remote-login-row">
          <button type="button" className="button primary" onClick={() => void finish("done")}>
            Listo, ya entré
          </button>
          <button type="button" className="button quiet" onClick={() => void finish("cancel")}>
            Cancelar
          </button>
        </div>
      </div>
    </main>
  );
}
