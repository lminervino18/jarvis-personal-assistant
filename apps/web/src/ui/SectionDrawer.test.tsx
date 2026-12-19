import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { settlesOpen } from "./SectionDrawer.js";
import { SectionNav } from "./SectionNav.js";

describe("sections drawer", () => {
  it("settles by speed first, then by how far it was dragged", () => {
    expect(settlesOpen(0.2, 0.9)).toBe(true);
    expect(settlesOpen(0.9, -0.9)).toBe(false);
    expect(settlesOpen(0.6, 0.1)).toBe(true);
    expect(settlesOpen(0.4, -0.1)).toBe(false);
  });

  it("lists JARVIS and its sections in the same order as the computer's sidebar, marking the open one", () => {
    const html = renderToStaticMarkup(<SectionNav current="publications" state="idle" label="Listo" online getLevels={() => ({ input: 0, output: 0 })} onSelect={() => {}} />);
    const labels = [...html.matchAll(/<span>([^<]+)<\/span><\/button>/g)].map((match) => match[1]);
    expect(labels).toEqual(["Proyectos", "Archivos", "Creaciones", "Agenda", "Construir", "Configuración"]);
    expect(html.indexOf("<strong>JARVIS</strong>")).toBeGreaterThan(-1);
    expect(html.indexOf("<strong>JARVIS</strong>")).toBeLessThan(html.indexOf("<span>Proyectos</span>"));
    expect(html).toMatch(/aria-current="page"[^>]*><svg[^]*?<span>Creaciones<\/span>/);
  });
});
