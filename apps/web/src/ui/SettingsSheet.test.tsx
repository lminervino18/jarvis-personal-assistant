import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Settings } from "./SettingsSheet.js";

const props = { speech: true, speakerOn: false, online: true, onToggleSpeaker: () => {}, onEnablePush: async () => ({ ok: true as const }), onLogout: () => {} };

describe("Configuración", () => {
  it("groups everything in titled sections that share one look", () => {
    const html = renderToStaticMarkup(<Settings {...props} />);
    for (const title of ["Voz", "Motores", "Notificaciones", "Conexiones", "App", "Gastos", "Productos de Ovante", "Diagnóstico de voz", "Extensión de Chrome", "Dispositivos", "Cuenta"]) expect(html).toContain(`<span class="set-title"><span>${title}</span>`);
    expect(html.match(/class="set-section"/g)).toHaveLength(11);
    expect(html).toContain("Leer respuestas en voz alta");
    expect(html).toContain("Cerrar sesión");
  });

  it("leaves out the voice section and the account when there is nothing to show", () => {
    const html = renderToStaticMarkup(<Settings {...props} speech={false} onLogout={undefined} demo />);
    expect(html).not.toContain("<span>Voz</span>");
    expect(html).not.toContain("<span>Cuenta</span>");
    expect(html).not.toContain("<span>Motores</span>");
    expect(html).not.toContain("<span>Dispositivos</span>");
    expect(html).not.toContain("<span>Extensión de Chrome</span>");
  });

  it("opens the guide of the Chrome extensions and offers the link for other people with two rows only", () => {
    const html = renderToStaticMarkup(<Settings {...props} />);
    expect(html).toContain('href="/extension"');
    expect(html).toContain("Link para otras personas");
    expect(html).not.toContain("/extension/zip/");
    expect(html).not.toContain("Juan");
  });

  it("starts with every section closed and out of reach until its header opens it", () => {
    const html = renderToStaticMarkup(<Settings {...props} />);
    expect(html.match(/class="set-toggle" aria-expanded="false"/g)).toHaveLength(11);
    expect(html.match(/class="set-body" role="region" aria-labelledby="[^"]+" inert=""/g)).toHaveLength(11);
  });
});
