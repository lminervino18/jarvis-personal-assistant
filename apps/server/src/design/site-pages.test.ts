import { describe, expect, it } from "vitest";
import { nextPages, pageFamily, pagePath } from "./site-pages.js";

const ORIGIN = "https://estudio.example";

describe("pages of a site worth auditing", () => {
  it("keeps only the pages of the site itself, without query or fragment", () => {
    expect(pagePath(ORIGIN, "/", "/servicios/")).toBe("/servicios");
    expect(pagePath(ORIGIN, "/proyectos/", "casa-a?x=1#fotos")).toBe("/proyectos/casa-a");
    expect(pagePath(ORIGIN, "/", "nosotros/index.html")).toBe("/nosotros");
    expect(pagePath(ORIGIN, "/", "#contacto")).toBe("/");
    expect(pagePath(ORIGIN, "/", "https://wa.me/549")).toBeUndefined();
    expect(pagePath(ORIGIN, "/", "mailto:hola@estudio.example")).toBeUndefined();
    expect(pagePath(ORIGIN, "/", "/docs/brochure.pdf")).toBeUndefined();
    expect(pagePath(ORIGIN, "/", "http://[")).toBeUndefined();
  });

  it("puts the pages of one template in one family", () => {
    expect(pageFamily("/servicios")).toBe("/servicios");
    expect(pageFamily("/proyectos/casa-a")).toBe("/proyectos/*");
    expect(pageFamily("/en/projects/house-a")).toBe("/en/projects/*");
  });

  it("opens one page per family, in the order they are linked, up to the room left", () => {
    const seen = new Set(["/"]);
    expect(nextPages(["/", "/nosotros", "/proyectos", "/proyectos/casa-a", "/proyectos/casa-b", "/contacto", "/nosotros"], seen, 6)).toEqual(["/nosotros", "/proyectos", "/proyectos/casa-a", "/contacto"]);
    expect(nextPages(["/nosotros", "/servicios", "/contacto"], seen, 2)).toEqual(["/nosotros", "/servicios"]);
    expect(nextPages(["/proyectos/casa-b"], new Set(["/", "/proyectos/*"]), 6)).toEqual([]);
  });
});
