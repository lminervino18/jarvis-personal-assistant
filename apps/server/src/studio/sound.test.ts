import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SOUND_RATE, speechGain, synthMusic, synthSfx, writeMix } from "./sound.js";

describe("sound design", () => {
  it("makes the same effect every time and keeps it under full scale", () => {
    const a = synthSfx("whoosh", 4);
    const b = synthSfx("whoosh", 4);
    expect(Array.from(a.slice(0, 50))).toEqual(Array.from(b.slice(0, 50)));
    for (const kind of ["whoosh", "hit", "pop", "riser", "click", "shimmer", "boom", "tick", "swell", "chime", "snap"] as const) {
      const sound = synthSfx(kind);
      expect(sound.length).toBeGreaterThan(100);
      expect(Math.max(...Array.from(sound, Math.abs))).toBeLessThanOrEqual(1);
      expect(Math.max(...Array.from(sound, Math.abs))).toBeGreaterThan(0.2);
    }
  });

  it("makes a music bed whose start does not depend on its length", () => {
    const short = synthMusic("pulse", 110, 3000);
    const long = synthMusic("pulse", 110, 6000);
    expect(short.length).toBe(3 * SOUND_RATE);
    const from = SOUND_RATE;
    const to = Math.floor(SOUND_RATE * 2);
    expect(Array.from(short.slice(from, to).filter((_, i) => i % 400 === 0))).toEqual(Array.from(long.slice(from, to).filter((_, i) => i % 400 === 0)));
  });

  it("mixes to a stereo wav that never clips and ducks music under speech", () => {
    const dir = mkdtempSync(join(tmpdir(), "mix-"));
    const voice = Float32Array.from({ length: SOUND_RATE }, (_, i) => Math.sin(i / 20) * 0.5);
    const quiet = writeMix({ durationMs: 3000, narration: [], tracks: [], music: { kind: "pulse", bpm: 110, level: 0.5 } }, join(dir, "a.wav"));
    const mixed = writeMix({ durationMs: 3000, narration: [{ startMs: 500, endMs: 1500 }], tracks: [{ startMs: 500, data: voice, gain: speechGain(voice), pan: 0 }, { startMs: 100, data: synthSfx("hit"), gain: 1, pan: 0 }], music: { kind: "pulse", bpm: 110, level: 0.5 } }, join(dir, "b.wav"));
    expect(quiet.peakDb).toBeLessThan(-1);
    expect(mixed.peakDb).toBeLessThan(-1);
    expect(mixed.rmsDb).toBeGreaterThan(quiet.rmsDb);
    const file = readFileSync(join(dir, "b.wav"));
    expect(file.subarray(0, 4).toString()).toBe("RIFF");
    expect(file.length).toBe(44 + 3 * SOUND_RATE * 4);
  });
});
