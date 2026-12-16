import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Settings } from "./SettingsSheet.js";

const props = { speech: true, speakerOn: false, online: true, onToggleSpeaker: () => {}, onEnablePush: async () => ({ ok: true as const }), onLogout: () => {}, onTrainVoice: () => {} };

describe("Configuración", () => {
  it("groups everything in titled sections that share one look", () => {
    const html = renderToStaticMarkup(<Settings {...props} />);
    for (const title of ["Voz", "Motores", "Notificaciones", "Conexiones", "Dispositivos", "Cuenta"]) expect(html).toContain(`<span class="set-title"><span>${title}</span>`);
    expect(html.match(/class="set-section"/g)).toHaveLength(6);
    expect(html).toContain("Leer respuestas en voz alta");
    expect(html).toContain("Cerrar sesión");
  });

  it("leaves out the voice section and the account when there is nothing to show", () => {
    const html = renderToStaticMarkup(<Settings {...props} speech={false} onLogout={undefined} onTrainVoice={undefined} demo />);
    expect(html).not.toContain("<span>Voz</span>");
    expect(html).not.toContain("<span>Cuenta</span>");
    expect(html).not.toContain("<span>Motores</span>");
    expect(html).not.toContain("<span>Dispositivos</span>");
  });

  it("starts with every section closed and out of reach until its header opens it", () => {
    const html = renderToStaticMarkup(<Settings {...props} />);
    expect(html.match(/class="set-toggle" aria-expanded="false"/g)).toHaveLength(6);
    expect(html.match(/class="set-body" role="region" aria-labelledby="[^"]+" inert=""/g)).toHaveLength(6);
  });
});
