import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StudioPlan } from "@jarvis/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { ANALYSIS_RATE } from "./beats.js";
import { defaultQuery, MusicLibrary, snapToBeats } from "./music.js";
import { pickTrack } from "./music-youtube.js";
import { SOUND_RATE, synthMusic } from "./sound.js";
import { anchorToWords } from "./anchors.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-music-"));
  dirs.push(dir);
  return dir;
};

const scene = (id: string, durationMs: number, extra: object = {}) => ({ id, name: id, durationMs, layers: [], cues: [], ...extra });
function planOf(scenes: object[]): StudioPlan {
  return StudioPlan.parse({
    title: "Reel",
    format: "vertical",
    style: { palette: { bg: "#000000", ink: "#ffffff", accent: "#ff0000", accent2: "#00ff00", paper: "#eeeeee" }, fonts: { display: "Inter", body: "Inter" } },
    scenes,
    audio: { voice: "none", music: { kind: "pulse", bpm: 120 }, sfx: true },
  });
}

describe("snapToBeats", () => {
  const beat = 500;

  it("puts every cut on a beat and leaves the closing scene as long as it was, however many times it runs", () => {
    const plan = planOf([scene("a", 1730), scene("b", 2290), scene("c", 2000)]);
    const snapped = snapToBeats(plan, beat, [0, 0, 0]);
    const ends = snapped.scenes.reduce<number[]>((all, item) => [...all, (all.at(-1) ?? 0) + item.durationMs], []);
    expect(ends[0]! % beat).toBeLessThan(20);
    expect(ends[1]! % beat < 20 || beat - (ends[1]! % beat) < 20).toBe(true);
    expect(snapped.scenes.at(-1)!.durationMs).toBe(2000);
    expect(snapToBeats(snapped, beat, [0, 0, 0])).toEqual(snapped);
  });

  it("never cuts a scene shorter than its voice needs", () => {
    const plan = planOf([scene("a", 2000), scene("b", 2000)]);
    const snapped = snapToBeats(plan, beat, [2600, 0]);
    expect(snapped.scenes[0]!.durationMs).toBeGreaterThanOrEqual(2600);
  });

  it("moves a hit onto the beat, a whoosh so it peaks on it, and leaves a cue that names a word", () => {
    const plan = planOf([scene("a", 3000, { cues: [{ atMs: 980, kind: "hit" }, { atMs: 1500, kind: "whoosh" }, { atMs: 1230, kind: "pop", atWord: "hola" }] })]);
    const [moved] = snapToBeats(plan, beat, [0]).scenes;
    expect(moved!.cues.map((cue) => cue.atMs)).toEqual([1000, 1625, 1230]);
  });
});

describe("anchorToWords", () => {
  const words = [
    { text: "Hola,", fromMs: 300, toMs: 600 },
    { text: "tu", fromMs: 700, toMs: 800 },
    { text: "web", fromMs: 1200, toMs: 1500 },
  ];

  it("starts a layer on its word and carries its keys along", () => {
    const layer = { id: "t", type: "text", text: "Tu web", size: 10, atWord: "WEB", x: [{ t: 0, v: 0.2 }, { t: 400, v: 0.5 }], reveal: "pop" };
    const anchored = anchorToWords(planOf([scene("a", 3000, { layers: [layer] })]).scenes[0]!, words);
    const moved = anchored.layers[0]!;
    expect(moved.fromMs).toBe(1110);
    expect(moved.x).toEqual([{ t: 1110, v: 0.2 }, { t: 1510, v: 0.5 }]);
  });

  it("keeps a layer whose word is not said", () => {
    const layer = { id: "t", type: "text", text: "Tu web", size: 10, atWord: "nada", fromMs: 200 };
    const scene0 = planOf([scene("a", 3000, { layers: [layer] })]).scenes[0]!;
    expect(anchorToWords(scene0, words).layers[0]!.fromMs).toBe(200);
  });

  it("places an effect on the word, without accents getting in the way", () => {
    const [cue] = anchorToWords(planOf([scene("a", 3000, { cues: [{ atMs: 0, kind: "hit", atWord: "Hola" }] })]).scenes[0]!, words).cues;
    expect(cue!.atMs).toBe(280);
  });
});

describe("pickTrack", () => {
  const result = (title: string, seconds: number, channel = "x") => ({ id: "abcdefghijk", title, seconds, channel });

  it("takes a single free track over a mix of an hour", () => {
    const picked = pickTrack([result("Upbeat Mix 1 Hour No Copyright", 3600), result("Beat Your Competition – Vibe Tracks (No Copyright Music)", 174, "Audio Library")], true, 20);
    expect(picked?.seconds).toBe(174);
  });

  it("asks for a free-use mark when the music has to be free", () => {
    expect(pickTrack([result("Cool Song Official Audio", 200)], true, 20)).toBeUndefined();
    expect(pickTrack([result("Cool Song Official Audio", 200)], false, 20)?.seconds).toBe(200);
  });

  it("skips what is too short for the video, and lives, lyrics and loops", () => {
    expect(pickTrack([result("Short Beat (No Copyright)", 12), result("Live set no copyright", 300), result("Song lyrics no copyright", 200)], true, 20)).toBeUndefined();
  });
});

describe("MusicLibrary", () => {
  it("finds a track once, reads its pulse and cuts the stretch that starts on a bar", async () => {
    const calls: string[][] = [];
    const exec = async (command: string, args: string[]) => {
      calls.push([command, ...args]);
      const out = args.at(-1)!;
      if (out.endsWith("analysis.f32")) {
        const bed = synthMusic("pulse", 120, 40_000);
        const ratio = SOUND_RATE / ANALYSIS_RATE;
        writeFileSync(out, Buffer.from(Float32Array.from({ length: Math.floor(bed.length / ratio) }, (_, i) => bed[Math.floor(i * ratio)]!).buffer));
      } else if (out.endsWith(".f32.part")) writeFileSync(out, Buffer.from(new Float32Array(SOUND_RATE * 14).fill(0.1).buffer));
      else writeFileSync(out, "mp3");
      return { stdout: "", stderr: "" };
    };
    let fetched = 0;
    const source = {
      fetch: async (_request: { query: string }, dir: string) => {
        fetched++;
        const path = join(dir, "downloaded.mp3");
        writeFileSync(path, "x");
        return { path, title: "Free Groove" };
      },
    };
    const library = new MusicLibrary(temp(), source, exec);
    const input = { query: "upbeat groove", free: true, durationMs: 12_000, plannedBpm: 124 };
    const bed = await library.prepare(input);
    expect(bed?.title).toBe("Free Groove");
    expect(bed!.bpm).toBeGreaterThan(120);
    expect(bed!.bpm).toBeLessThan(131);
    expect(bed!.data.length).toBe(SOUND_RATE * 14);
    await library.prepare(input);
    expect(fetched).toBe(1);
    const cut = calls.find((call) => call.includes("atempo=" + (124 / 120).toFixed(4)) || call.some((arg) => arg.startsWith("atempo")));
    expect(cut).toBeDefined();
  });

  it("gives up cleanly when the track has no pulse", async () => {
    const exec = async (_command: string, args: string[]) => {
      writeFileSync(args.at(-1)!, args.at(-1)!.endsWith(".f32") ? Buffer.from(new Float32Array(ANALYSIS_RATE * 30).buffer) : "mp3");
      return { stdout: "", stderr: "" };
    };
    const source = { fetch: async (_request: object, dir: string) => ({ path: join(dir, "t.mp3"), title: "Silence" }) };
    writeFileSync(join(temp(), "x"), "");
    const library = new MusicLibrary(temp(), source, exec);
    expect(await library.prepare({ query: "silence", free: true, durationMs: 10_000, plannedBpm: 110 })).toBeUndefined();
  });

  it("builds a search from the mood and the tempo when the plan names none", () => {
    expect(defaultQuery("bright", 112)).toContain("112 bpm");
  });
});

describe("takeTiming", () => {
  const scenes = [scene("a", 3000), scene("b", 3000), scene("c", 2000)].map((item) => planOf([item]).scenes[0]!);
  const take = (takeStartMs: number, from: number, to: number) => ({ path: "x", durationMs: 4000, words: [{ text: "hola", fromMs: from, toMs: to }], characters: 4, cached: false, engine: "e", takeStartMs });

  it("starts each scene where its stretch of the take starts and ends it where the next one begins", async () => {
    const { takeTiming } = await import("./studio-pipeline.js");
    const timing = takeTiming(scenes, [take(0, 70, 1500), take(1800, 70, 1200), take(3400, 70, 900)], [0, 1, 2]);
    expect(timing.get(0)).toEqual({ durationMs: 1800, delayMs: 0 });
    expect(timing.get(1)).toEqual({ durationMs: 1600, delayMs: 0 });
    expect(timing.get(2)!.durationMs).toBeGreaterThanOrEqual(2000);
  });

  it("leaves air after a phrase that asks for it", async () => {
    const { takeTiming } = await import("./studio-pipeline.js");
    const held = scenes.map((item, index) => ({ ...item, narration: { text: "hola", delayMs: 0, ...(index === 0 ? { holdMs: 1000 } : {}) } }));
    const timing = takeTiming(held, [take(0, 70, 1500), take(1800, 70, 1200), take(3400, 70, 900)], [0, 1, 2]);
    expect(timing.get(0)).toEqual({ durationMs: 2800, delayMs: 0 });
    expect(timing.get(1)).toEqual({ durationMs: 1600, delayMs: 0 });
  });

  it("leaves the plan alone when the voice did not come from one take", async () => {
    const { takeTiming } = await import("./studio-pipeline.js");
    expect(takeTiming(scenes, [{ ...take(0, 0, 1), takeStartMs: undefined as unknown as number }], [0]).size).toBe(0);
  });
});
