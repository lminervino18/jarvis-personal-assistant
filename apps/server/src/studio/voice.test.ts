import { describe, expect, it } from "vitest";
import { estimateWords, StudioVoices } from "./voice.js";

function burst(rate: number, parts: { silenceMs: number; speechMs: number }[]): Int16Array {
  const out: number[] = [];
  for (const part of parts) {
    for (let i = 0; i < (part.silenceMs / 1000) * rate; i++) out.push(0);
    for (let i = 0; i < (part.speechMs / 1000) * rate; i++) out.push(Math.round(Math.sin(i / 9) * 12000));
  }
  return Int16Array.from(out);
}

describe("estimateWords", () => {
  it("spreads the words over the stretches with sound and skips the silence", () => {
    const samples = burst(16000, [
      { silenceMs: 200, speechMs: 1000 },
      { silenceMs: 600, speechMs: 1000 },
    ]);
    const words = estimateWords(samples, 16000, "casa mesa pino lomo");
    expect(words).toHaveLength(4);
    expect(words[0]!.fromMs).toBeGreaterThanOrEqual(190);
    expect(words[0]!.fromMs).toBeLessThan(260);
    expect(words[1]!.toMs).toBeLessThanOrEqual(1220);
    expect(words[2]!.fromMs).toBeGreaterThan(1750);
    for (let i = 1; i < words.length; i++) expect(words[i]!.fromMs).toBeGreaterThanOrEqual(words[i - 1]!.fromMs);
  });

  it("falls back to an even spread for silent audio", () => {
    expect(estimateWords(new Int16Array(16000), 16000, "a b")).toHaveLength(2);
  });
});

describe("StudioVoices", () => {
  it("falls back to Piper and says so", () => {
    const voices = new StudioVoices({ piperUrl: "http://piper:5000" }, "/tmp/x");
    const chosen = voices.choose("natural");
    expect(chosen?.engine.id).toBe("piper");
    expect(chosen?.note).toContain("Piper");
    expect(voices.choose("none")).toBeUndefined();
  });

  it("has no voice when nothing is configured", () => {
    expect(new StudioVoices({}, "/tmp/x").choose("piper")).toBeUndefined();
  });
});
