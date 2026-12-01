import { describe, expect, it } from "vitest";
import { deleteWarning, expiresIn, publicationMeta, type Publication } from "./api.js";

const now = new Date("2026-12-01T12:00:00Z");
const hours = (n: number) => new Date(now.getTime() + n * 3_600_000).toISOString();
const page: Publication = { kind: "page", id: "p1", title: "Cena", url: "https://p.example.test/cena", createdAt: now.toISOString(), expiresAt: hours(24 * 6), keepable: true, responses: 0 };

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

  it("names the answers that go with a page before deleting it", () => {
    expect(deleteWarning(page)).toBe("¿Borrar para siempre?");
    expect(deleteWarning({ ...page, responses: 1 })).toBe("¿Borrar para siempre, con su respuesta?");
    expect(deleteWarning({ ...page, responses: 4 })).toBe("¿Borrar para siempre, con sus 4 respuestas?");
  });
});
