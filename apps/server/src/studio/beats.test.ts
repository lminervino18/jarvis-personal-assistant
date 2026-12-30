import { describe, expect, it } from "vitest";
import { analyzeBeats, ANALYSIS_RATE, bestStart } from "./beats.js";
import { SOUND_RATE, synthMusic } from "./sound.js";

function toAnalysisRate(input: Float32Array): Float32Array {
  const ratio = SOUND_RATE / ANALYSIS_RATE;
  return Float32Array.from({ length: Math.floor(input.length / ratio) }, (_, i) => input[Math.floor(i * ratio)]!);
}

describe("analyzeBeats", () => {
  it.each([100, 124, 140])("finds the tempo and puts its downbeat on the kick of a %i bpm track", (bpm) => {
    const grid = analyzeBeats(toAnalysisRate(synthMusic("pulse", bpm, 24_000)));
    expect(grid).toBeDefined();
    expect(Math.abs(grid!.bpm - bpm) / bpm).toBeLessThan(0.03);
    const kickEvery = grid!.beatMs * 2;
    const offset = grid!.downbeatMs % kickEvery;
    const off = Math.min(offset, kickEvery - offset);
    expect(off).toBeLessThan(60);
    expect(grid!.confidence).toBeGreaterThan(0.12);
  });

  it("has no pulse to find in silence", () => {
    const grid = analyzeBeats(new Float32Array(ANALYSIS_RATE * 20));
    expect(grid === undefined || grid.confidence < 0.12).toBe(true);
  });

  it("starts a short piece on a bar and inside the track", () => {
    const grid = analyzeBeats(toAnalysisRate(synthMusic("pulse", 120, 40_000)))!;
    const { startMs } = bestStart(grid, 12_000, 40_000);
    expect(startMs).toBeGreaterThanOrEqual(0);
    expect(startMs + 12_000).toBeLessThan(40_000);
    expect(((startMs - grid.downbeatMs) / (grid.beatMs * 4)) % 1).toBeCloseTo(0, 5);
  });
});
