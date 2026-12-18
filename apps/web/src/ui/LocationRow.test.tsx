import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { JarvisApp, LocationSharing } from "../native/app.js";
import { LocationRow } from "./LocationRow.js";

const app = {} as JarvisApp;
const render = (location: LocationSharing) => renderToStaticMarkup(<LocationRow app={app} initialLocation={location} />);

describe("LocationRow", () => {
  it("starts off and says JARVIS does not know where the owner is", () => {
    const html = render({ enabled: false, blocked: false });
    expect(html).toContain("Saber dónde estoy");
    expect(html).not.toContain("checked");
    expect(html).toContain("JARVIS no sabe dónde estás.");
  });

  it("says it only looks once and never follows the owner once on", () => {
    const html = render({ enabled: true, blocked: false });
    expect(html).toContain("checked");
    expect(html).toContain("Nunca te sigue.");
  });

  it("points to the iPhone's settings when iOS refused the permission", () => {
    expect(render({ enabled: false, blocked: true })).toContain("Ajustes › JARVIS › Ubicación");
  });

  it("links to the iPhone's settings when the permission is refused, asked each time or only gives the area", () => {
    expect(render({ enabled: false, blocked: true })).toContain('href="app-settings:"');
    const once = render({ enabled: true, blocked: false, askAgain: true });
    expect(once).toContain("Permitir una vez");
    expect(once).toContain('href="app-settings:"');
    expect(render({ enabled: true, blocked: false, precise: false })).toContain("Ubicación exacta");
    expect(render({ enabled: true, blocked: false })).not.toContain("app-settings:");
  });

  it("offers a test reading only while it is on", () => {
    expect(render({ enabled: true, blocked: false })).toContain("Probar");
    expect(render({ enabled: false, blocked: false })).not.toContain("Probar");
  });
});

