import { useEffect, useState } from "react";
import { RowIcon } from "./SettingsParts.js";

const OWNER_GUIDE = "/extension";
const EXTERNAL_GUIDE = "/extension/guia/grabador";
const COPIED_MS = 2500;

/** The two Chrome extensions: the owner's page with the guides and the keys, and the link to give to anyone else. */
export function ChromeExtensionGroup() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const copyExternal = async () => {
    const done = await navigator.clipboard?.writeText(`${window.location.origin}${EXTERNAL_GUIDE}`).then(() => true, () => false);
    if (done) setCopied(true);
  };
  return (
    <div className="group">
      <a className="row row-nav" href={OWNER_GUIDE} target="_blank" rel="noreferrer" aria-label="Guías y claves de las extensiones (se abre en otra pestaña)">
        <span className="row-lead">
          <RowIcon glyph="browser" tone="cyan" />
          <span className="row-stack">
            <span>Guías y claves</span>
            <small>JARVIS, el Grabador de reuniones y sus claves</small>
          </span>
        </span>
        <span className="row-value" aria-hidden="true">
          Abrir
        </span>
      </a>
      <div className="row">
        <span className="row-lead">
          <RowIcon glyph="person" tone="gray" />
          <span className="row-stack">
            <span>Link para otras personas</span>
            <small>Guía para instalar el Grabador, con su zip</small>
          </span>
        </span>
        <button type="button" className="pill-button" aria-label="Copiar el link de la guía para otras personas" onClick={() => void copyExternal()}>
          {copied ? "Copiado" : "Copiar link"}
        </button>
        <span className="sr-only" role="status">
          {copied ? "Link copiado" : ""}
        </span>
      </div>
    </div>
  );
}
