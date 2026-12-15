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
});
