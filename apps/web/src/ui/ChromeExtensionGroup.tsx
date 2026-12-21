import { useEffect, useState } from "react";
import { RowIcon } from "./SettingsParts.js";

const DOWNLOADS = [
  { name: "JARVIS", detail: "Alt+J abre el panel en cualquier página", href: "/extension/zip/jarvis", glyph: "chip", tone: "cyan" },
  { name: "Grabador de reuniones", detail: "Graba y transcribe Meet; también va para Juan", href: "/extension/zip/reuniones", glyph: "mic", tone: "orange" },
] as const;

const PAGES = [
  { name: "Guía de instalación", detail: "Paso a paso de las dos extensiones", href: "/extension/guia", glyph: "link", tone: "blue" },
  { name: "Crear las claves", detail: "Una para JARVIS y otra para el Grabador", href: "/extension", glyph: "lock", tone: "violet" },
  { name: "Reuniones grabadas", detail: "Transcripciones y videos de la semana", href: "/extension/reuniones", glyph: "people", tone: "green" },
] as const;

const JUAN_GUIDE = "/extension/guia/grabador";
const COPIED_MS = 2500;

/** The two Chrome extensions: their guides, their zips and the pages to make keys and read the meetings. */
export function ChromeExtensionGroup() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const copyJuan = async () => {
    const done = await navigator.clipboard?.writeText(`${window.location.origin}${JUAN_GUIDE}`).then(() => true, () => false);
    if (done) setCopied(true);
  };
  return (
    <>
      <div className="group">
        {PAGES.map((page) => (
          <a key={page.href} className="row row-nav" href={page.href} target="_blank" rel="noreferrer" aria-label={`${page.name} (se abre en otra pestaña)`}>
            <span className="row-lead">
              <RowIcon glyph={page.glyph} tone={page.tone} />
              <span className="row-stack">
                <span>{page.name}</span>
                <small>{page.detail}</small>
              </span>
            </span>
            <span className="row-value" aria-hidden="true">
              Abrir
            </span>
          </a>
        ))}
        <div className="row">
          <span className="row-lead">
            <RowIcon glyph="person" tone="gray" />
            <span className="row-stack">
              <span>Guía para Juan</span>
              <small>Un link para mandarle: trae su zip y los pasos</small>
            </span>
          </span>
          <button type="button" className="pill-button" aria-label="Copiar el link de la guía para Juan" onClick={() => void copyJuan()}>
            {copied ? "Copiado" : "Copiar link"}
          </button>
          <span className="sr-only" role="status">
            {copied ? "Link copiado" : ""}
          </span>
        </div>
      </div>
      <div className="group">
        {DOWNLOADS.map((item) => (
          <div key={item.href} className="row">
            <span className="row-lead">
              <RowIcon glyph={item.glyph} tone={item.tone} />
              <span className="row-stack">
                <span>{item.name}</span>
                <small>{item.detail}</small>
              </span>
            </span>
            <a className="pill-button" href={item.href} download aria-label={`Descargar ${item.name}`}>
              Descargar
            </a>
          </div>
        ))}
        <p className="group-footer">Cada extensión te avisa sola cuando hay una versión nueva, con el botón para bajarla.</p>
      </div>
    </>
  );
}
