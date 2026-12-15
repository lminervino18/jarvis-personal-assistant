import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Settings } from "./SettingsSheet.js";

const props = { speech: true, speakerOn: false, online: true, onToggleSpeaker: () => {}, onEnablePush: async () => ({ ok: true as const }), onLogout: () => {}, onTrainVoice: () => {} };

describe("Configuración", () => {
  it("groups everything in titled sections that share one look", () => {
    const html = renderToStaticMarkup(<Settings {...props} />);
    for (const title of ["Voz", "Notificaciones", "Conexiones", "Dispositivos", "Inteligencia artificial", "Cuenta"]) expect(html).toMatch(new RegExp(`<h3 id="[^"]+">${title}</h3>`));
    expect(html.match(/class="set-section"/g)).toHaveLength(6);
    expect(html).toContain("Leer respuestas en voz alta");
    expect(html).toContain("Cerrar sesión");
  });

  it("leaves out the voice section and the account when there is nothing to show", () => {
    const html = renderToStaticMarkup(<Settings {...props} speech={false} onLogout={undefined} onTrainVoice={undefined} demo />);
    expect(html).not.toContain(">Voz</h3>");
    expect(html).not.toContain(">Cuenta</h3>");
    expect(html).not.toContain(">Inteligencia artificial</h3>");
    expect(html).not.toContain(">Dispositivos</h3>");
  });
});
