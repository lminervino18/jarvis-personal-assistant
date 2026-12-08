import { describe, expect, it } from "vitest";
import { categoryOf, deleteWarning, expiresIn, publicationMeta, tabsFor, type Publication } from "./api.js";

const now = new Date("2026-12-01T12:00:00Z");
const hours = (n: number) => new Date(now.getTime() + n * 3_600_000).toISOString();
const page: Publication = { kind: "page", id: "p1", title: "Cena", url: "https://p.example.test/cena", links: [{ label: "Página", url: "https://p.example.test/cena" }], state: "live", removable: true, createdAt: now.toISOString(), expiresAt: hours(24 * 6), keepable: true, responses: 0 };

describe("publication texts", () => {
  it("says how long is left in days, hours or minutes", () => {
    expect(expiresIn(hours(24 * 7), now)).toBe("7 días");
    expect(expiresIn(hours(30), now)).toBe("30 h");
    expect(expiresIn(hours(0.25), now)).toBe("15 min");
    expect(expiresIn(hours(-1), now)).toBe("1 min");
  });

  it("tells when it goes away, and the answers a page collected", () => {
    expect(publicationMeta(page, now)).toBe("Se borra en 6 días");
    expect(publicationMeta({ ...page, expiresAt: null, responses: 3 }, now)).toBe("Fijada, no vence · 3 respuestas");
    expect(publicationMeta({ ...page, kind: "app", removing: true }, now)).toBe("Borrándose…");
  });

  it("says where a creation in progress is, and that a failed one is about to be cleaned up", () => {
    const building: Publication = { ...page, kind: "app", url: "", links: [], state: "working", stage: "Construyendo", progress: { done: 2, total: 5 }, expiresAt: null, keepable: false };
    expect(publicationMeta(building, now)).toBe("Construyendo · 2 de 5 pasos");
    expect(publicationMeta({ ...building, state: "failed", expiresAt: hours(0.5) }, now)).toBe("Falló · se borra en 30 min");
  });

  it("sorts creations into tabs and only offers the tabs that have something", () => {
    const file = (mediaType: string): Publication => ({ ...page, kind: "file", mediaType });
    expect(categoryOf(file("video/mp4"))).toBe("videos");
    expect(categoryOf(file("image/png"))).toBe("images");
    expect(categoryOf(file("application/pdf"))).toBe("documents");
    expect(categoryOf({ ...page, kind: "task" })).toBe("projects");
    expect(tabsFor([page, file("video/mp4"), file("video/quicktime")]).map((tab) => [tab.id, tab.count])).toEqual([["all", 3], ["videos", 2], ["pages", 1]]);
  });

  it("names the answers that go with a page before deleting it", () => {
    expect(deleteWarning(page)).toBe("¿Borrar para siempre?");
    expect(deleteWarning({ ...page, responses: 1 })).toBe("¿Borrar para siempre, con su respuesta?");
    expect(deleteWarning({ ...page, responses: 4 })).toBe("¿Borrar para siempre, con sus 4 respuestas?");
  });
});
