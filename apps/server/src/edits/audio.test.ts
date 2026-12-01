import { describe, expect, it } from "vitest";
import { analyzeMusic, dbToGain, detectSpeech, duckingGains, MIX_RATE, refineWords, SFX_KINDS, synthesizeSfx, toWav, voiceTurns, wordPitches, wordSimilarity } from "./audio.js";

const RATE = 16_000;

function signal(seconds: number, parts: { from: number; to: number; db: number }[], floorDb = -62): Float32Array {
  const samples = new Float32Array(Math.round(seconds * RATE));
  let seed = 1;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  for (let index = 0; index < samples.length; index += 1) {
    const t = index / RATE;
    const part = parts.find((candidate) => t >= candidate.from && t < candidate.to);
    samples[index] = random() * dbToGain(floorDb) * 1.7 + (part ? Math.sin(2 * Math.PI * 600 * t) * dbToGain(part.db) * 1.41 : 0);
  }
  return samples;
}

describe("speech detection", () => {
  it("joins the silence of a plosive inside a word and splits at a real pause", () => {
    const audio = signal(3, [
      { from: 0.5, to: 0.9, db: -20 },
      { from: 0.96, to: 1.3, db: -20 },
      { from: 1.8, to: 2.4, db: -22 },
    ]);
    const speech = detectSpeech(audio, RATE);
    expect(speech).toHaveLength(2);
    expect(speech[0]?.[0]).toBeCloseTo(0.5, 1);
    expect(speech[0]?.[1]).toBeCloseTo(1.3, 1);
    expect(speech[1]?.[0]).toBeCloseTo(1.8, 1);
  });
});

describe("word timing", () => {
  const speech: [number, number][] = [
    [1.0, 1.62],
    [2.4, 3.0],
  ];

  it("moves a stretched start after a pause to where speech begins", () => {
    const [, second] = refineWords(
      [
        { text: "hola", start: 1.0, end: 1.6 },
        { text: "che", start: 2.0, end: 2.7 },
      ],
      speech,
    );
    expect(second?.start).toBe(2.4);
  });

  it("keeps the start of a nasal and never ends a word before the transcriber", () => {
    const [first, second] = refineWords(
      [
        { text: "hola", start: 1.0, end: 1.6 },
        { text: "mirá", start: 2.0, end: 2.9 },
      ],
      [
        [1.0, 1.4],
        [2.4, 2.6],
      ],
    );
    expect(second?.start).toBe(2.0);
    expect(first?.end).toBe(1.6);
    expect(second?.end).toBe(2.9);
  });
});

describe("music", () => {
  it("finds the tempo, beats on the kick and the drop of a click track", () => {
    const rate = 22_050;
    const seconds = 24;
    const samples = new Float32Array(rate * seconds);
    for (let beat = 0; beat * 0.5 < seconds; beat += 1) {
      const start = Math.round(beat * 0.5 * rate);
      const loud = beat * 0.5 >= 12 ? 1 : 0.15;
      for (let index = 0; index < rate * 0.12 && start + index < samples.length; index += 1) {
        const t = index / rate;
        samples[start + index] = (samples[start + index] ?? 0) + Math.sin(2 * Math.PI * 60 * t) * Math.exp(-30 * t) * loud;
      }
    }
    const shape = analyzeMusic(samples, rate);
    expect(shape.bpm).toBeGreaterThan(115);
    expect(shape.bpm).toBeLessThan(125);
    const gaps = shape.beats.slice(1).map((beat, index) => beat - (shape.beats[index] ?? 0));
    expect(gaps.every((gap) => Math.abs(gap - 0.5) < 0.05)).toBe(true);
    expect(shape.drops.some((drop) => Math.abs(drop - 12) < 0.6)).toBe(true);
  });
});

describe("ducking", () => {
  it("lowers the music while someone speaks and brings it back in the pause", () => {
    const gains = duckingGains(6, [[2, 4]], -4, -14);
    expect(gains[Math.round(3 * MIX_RATE)]).toBeCloseTo(dbToGain(-14), 3);
    expect(gains[Math.round(0.5 * MIX_RATE)]).toBeCloseTo(dbToGain(-4), 3);
    expect(gains[Math.round(5.5 * MIX_RATE)]).toBeCloseTo(dbToGain(-4), 3);
  });
});

describe("sound effects", () => {
  it("makes every kind without clipping, and variants differ", () => {
    for (const kind of SFX_KINDS) {
      const sound = synthesizeSfx(kind);
      expect(sound.length).toBeGreaterThan(0);
      expect(Math.max(...sound.map(Math.abs))).toBeLessThanOrEqual(1);
      expect(sound.every(Number.isFinite)).toBe(true);
    }
    expect(synthesizeSfx("whoosh", 1)).not.toEqual(synthesizeSfx("whoosh", 2));
  });

  it("writes a float WAV the encoder can read", () => {
    const wav = toWav(new Float32Array([0, 0.5, -0.5, 0]), MIX_RATE, 2);
    expect(wav.subarray(0, 4).toString()).toBe("RIFF");
    expect(wav.readUInt16LE(20)).toBe(3);
    expect(wav.length).toBe(44 + 16);
  });
});

describe("voices", () => {
  it("finds a word misheard by a letter alike enough to pair", () => {
    expect(wordSimilarity("Festejemos.", "Fistejemos")).toBeGreaterThan(0.85);
    expect(wordSimilarity("mañana", "concierto")).toBeLessThan(0.5);
  });

  it("measures the pitch of each word and tells two voices apart", () => {
    const rate = 8_000;
    const samples = new Float32Array(rate * 3);
    for (let index = 0; index < samples.length; index += 1) {
      const t = index / rate;
      const f0 = t < 1.5 ? 120 : 230;
      samples[index] = 0.4 * Math.sin(2 * Math.PI * f0 * t) + 0.2 * Math.sin(4 * Math.PI * f0 * t);
    }
    const words = [
      { text: "no", start: 0.2, end: 0.6 },
      { text: "sé", start: 0.7, end: 1.1 },
      { text: "no", start: 1.8, end: 2.2 },
    ];
    const pitches = wordPitches(samples, rate, words);
    expect(pitches[0]).toBeGreaterThan(110);
    expect(pitches[0]).toBeLessThan(130);
    expect(pitches[2]).toBeGreaterThan(215);
    const voiced = words.map((word, index) => ({ ...word, ...(pitches[index] ? { f0: pitches[index] } : {}) }));
    expect([...voiceTurns(voiced)]).toEqual([2]);
  });
});
