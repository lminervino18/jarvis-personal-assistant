import { afterEach, describe, expect, it, vi } from "vitest";
import { NARRATION_GRACE_MS, NarrationGuard } from "./narration-guard.js";

function guard() {
  const said: string[] = [];
  const settled: string[] = [];
  return { said, settled, guard: new NarrationGuard((text, done) => (said.push(text), done && settled.push(text))) };
}

afterEach(() => vi.useRealTimers());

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

  it("says a finished sentence once the model goes quiet, before its stream ends", () => {
    vi.useFakeTimers();
    const { said, settled, guard: g } = guard();
    g.push("Son las ");
    g.push("tres.");
    vi.advanceTimersByTime(NARRATION_GRACE_MS - 1);
    expect(said).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(settled).toEqual(["Son las tres."]);
    g.flush();
    expect(said).toEqual(["Son las tres."]);
  });

  it("keeps waiting while the sentence is unfinished, and lets a tool that starts in time take it back", () => {
    vi.useFakeTimers();
    const { said, guard: g } = guard();
    g.push("Te cuento que");
    vi.advanceTimersByTime(NARRATION_GRACE_MS * 3);
    expect(said).toEqual([]);
    g.push(" voy a revisar el chat.");
    vi.advanceTimersByTime(NARRATION_GRACE_MS / 2);
    g.drop();
    vi.advanceTimersByTime(NARRATION_GRACE_MS * 3);
    expect(said).toEqual([]);
  });
});
