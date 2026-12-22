import { useEffect, useState } from "react";
import { RowIcon } from "./SettingsParts.js";

interface Azure {
  linked: boolean;
  source?: "server" | "app";
  organization?: string;
  project?: string;
}

type Form = { organization: string; project: string; buildPipeline: string; signPipeline: string; token: string };
const EMPTY: Form = { organization: "", project: "", buildPipeline: "", signPipeline: "", token: "" };

async function read(): Promise<Azure | undefined> {
  const response = await fetch("/api/ios/azure", { credentials: "same-origin" }).catch(() => undefined);
  return response?.ok ? ((await response.json().catch(() => undefined)) as Azure | undefined) : undefined;
}

/** Connects Azure Pipelines for the iPhone app: the token is pasted here, stored encrypted and never shown again. */
export function AzureGroup({ initial }: { initial?: Azure } = {}) {
  const [azure, setAzure] = useState<Azure | "loading" | "failed">(initial ?? "loading");
  const [form, setForm] = useState<Form>(EMPTY);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"idle" | "busy" | "invalid" | "failed">("idle");
  useEffect(() => {
    if (initial) return;
    let alive = true;
    void read().then((next) => alive && setAzure(next ?? "failed"));
    return () => {
      alive = false;
    };
  }, [initial]);
  if (azure === "loading") return <p className="group-footer">Mirando Azure…</p>;
  if (azure === "failed") return <p className="group-footer">No pude leer el estado de Azure. Probá de nuevo en un rato.</p>;

  const set = (key: keyof Form) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });
  const ready = form.organization.trim() && form.project.trim() && form.token.trim().length >= 20 && Number(form.buildPipeline) > 0 && Number(form.signPipeline) > 0;
  const connect = async () => {
    setState("busy");
    const response = await fetch("/api/ios/azure", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...form, buildPipeline: Number(form.buildPipeline), signPipeline: Number(form.signPipeline) }),
    }).catch(() => undefined);
    if (response?.ok) {
      setForm(EMPTY);
      setAzure((await response.json()) as Azure);
      return setState("idle");
    }
    setState(response?.status === 400 ? "invalid" : "failed");
  };
  const disconnect = async () => {
    const response = await fetch("/api/ios/azure/disconnect", { method: "POST", credentials: "same-origin" }).catch(() => undefined);
    if (response?.ok) setAzure((await response.json()) as Azure);
  };

  const head = (linked: boolean, detail: string) => (
    <div className="spend-card-head">
      <RowIcon glyph="phone" tone="blue" />
      <div className="spend-card-name">
        <strong>Azure Pipelines</strong>
        <small>{detail}</small>
      </div>
      <span className="spend-badge" data-status={linked ? "paid" : "later"}>
        {linked ? "Conectado" : "Sin conectar"}
      </span>
    </div>
  );
  if (azure.linked) {
    return (
      <div className="spend-card" data-status="paid">
        {head(true, `Compila y firma la app del iPhone · ${azure.organization} / ${azure.project}${azure.source === "server" ? " · desde el servidor" : ""}`)}
        {azure.source === "app" && (
          <button type="button" className="spend-unlink" onClick={() => void disconnect()}>
            Desconectar Azure
          </button>
        )}
      </div>
    );
  }
  if (!open) {
    return (
      <div className="spend-card" data-status="later">
        {head(false, "Compila y firma la app del iPhone")}
        <button type="button" className="tone-pill" data-tone="blue" onClick={() => setOpen(true)}>
          Conectar Azure
        </button>
      </div>
    );
  }
  return (
    <form
      className="spend-card spend-connect"
      data-status="later"
      onSubmit={(event) => {
        event.preventDefault();
        void connect();
      }}
    >
      {head(false, "Compila y firma la app del iPhone")}
      <ol>
        <li>En Azure DevOps creá un token (User settings › Personal access tokens) con el permiso Build › Read &amp; execute y vencimiento.</li>
        <li>Pegalo acá con los datos de tu proyecto. Queda guardado cifrado y no se vuelve a mostrar.</li>
      </ol>
      <input aria-label="Organización de Azure" placeholder="Organización" autoComplete="off" value={form.organization} onChange={set("organization")} />
      <input aria-label="Proyecto de Azure" placeholder="Proyecto" autoComplete="off" value={form.project} onChange={set("project")} />
      <input aria-label="Número del pipeline de compilación" placeholder="Número de jarvis-ios-build" inputMode="numeric" autoComplete="off" value={form.buildPipeline} onChange={set("buildPipeline")} />
      <input aria-label="Número del pipeline de firma" placeholder="Número de jarvis-ios-sign" inputMode="numeric" autoComplete="off" value={form.signPipeline} onChange={set("signPipeline")} />
      <input type="password" aria-label="Token de Azure DevOps" placeholder="Pegá el token" autoComplete="off" value={form.token} onChange={set("token")} />
      <div className="spend-actions">
        <button type="submit" className="tone-pill" data-tone="green" disabled={state === "busy" || !ready}>
          {state === "busy" ? "Conectando…" : "Conectar"}
        </button>
        <button type="button" className="tone-pill" data-tone="gray" onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
      {state === "invalid" && <p className="spend-warning" role="alert">Azure no aceptó esos datos. Revisá el token, la organización, el proyecto y los números.</p>}
      {state === "failed" && <p className="spend-warning" role="alert">No pude hablar con Azure. Probá de nuevo en un rato.</p>}
    </form>
  );
}
