import { describe, expect, it } from "vitest";
import { QuickSessions } from "./quick-sessions.js";

describe("QuickSessions", () => {
  it("remembers only the last exchanges and shortens long answers", () => {
    const sessions = new QuickSessions(() => 0);
    for (let index = 1; index <= 5; index += 1) sessions.remember("a", `pregunta ${index}`, "respuesta ".repeat(100));
    const memory = sessions.recall("a");
    expect(memory).not.toContain("pregunta 2");
    expect(memory).toContain("pregunta 3");
    expect(memory).toContain("pregunta 5");
    expect(memory.length).toBeLessThan(3 * 1000);
    expect(memory).toContain("…");
  });

  it("forgets a session after ten idle minutes and keeps sessions apart", () => {
    let now = 0;
    const sessions = new QuickSessions(() => now);
    sessions.remember("a", "hola", "chau");
    sessions.remember("b", "otra", "cosa");
    now = 9 * 60_000;
    sessions.remember("b", "sigo", "acá");
    expect(sessions.recall("a")).toContain("hola");
    now = 11 * 60_000;
    expect(sessions.recall("a")).toBe("");
    expect(sessions.recall("b")).toContain("sigo");
    expect(sessions.recall("nunca")).toBe("");
  });

  it("caps how many sessions it holds", () => {
    const sessions = new QuickSessions(() => 1);
    for (let index = 0; index < 80; index += 1) sessions.remember(`s${index}`, "q", "a");
    expect(sessions.recall("s0")).toBe("");
    expect(sessions.recall("s79")).toContain("q");
  });
});
