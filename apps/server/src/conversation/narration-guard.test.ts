import { describe, expect, it } from "vitest";
import { NarrationGuard } from "./narration-guard.js";

function guard() {
  const said: string[] = [];
  return { said, guard: new NarrationGuard((text) => said.push(text)) };
}

describe("narration guard", () => {
  it("throws away the sentence said just before a tool", () => {
    const { said, guard: g } = guard();
    g.push("Necesito leer el chat para ver los gastos. ");
    g.drop();
    g.push("Cada uno le manda 22450.");
    g.flush();
    expect(said.join("")).toBe("Cada uno le manda 22450.");
  });

  it("says a sentence as soon as the next one starts, so a real answer is barely delayed", () => {
    const { said, guard: g } = guard();
    g.push("Primero esto. ");
    expect(said).toEqual([]);
    g.push("Después");
    expect(said).toEqual(["Primero esto. "]);
    g.push(" aquello. Y por último eso");
    expect(said.join("")).toBe("Primero esto. Después aquello. ");
    g.flush();
    expect(said.join("")).toBe("Primero esto. Después aquello. Y por último eso");
  });

  it("says a one-sentence answer when the reply ends", () => {
    const { said, guard: g } = guard();
    g.push("Son las tres.");
    expect(said).toEqual([]);
    g.flush();
    expect(said).toEqual(["Son las tres."]);
  });
});
