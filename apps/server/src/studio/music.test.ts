import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StudioPlan } from "@jarvis/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { ANALYSIS_RATE } from "./beats.js";
import { CATALOG, rankTracks, type CatalogTrack } from "./music-catalog.js";
import { MusicLibrary, musicNote, snapToBeats } from "./music.js";
import { SongTastes } from "./song-tastes.js";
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

describe("MusicLibrary", () => {
  const song = (id: string, title: string, extra: Partial<CatalogTrack> = {}): CatalogTrack => ({ id, title, author: "Autora", kind: "pulse", energy: 4, bpm: 120, seconds: 40, tags: "electrónica, electronic", page: "https://example.com", url: `https://example.com/${id}.mp3`, sha256: createHash("sha256").update(id).digest("hex"), ...extra });
  const catalog = [song("uno", "Uno"), song("dos", "Dos", { kind: "bright", tags: "funk, bajo, bass" }), song("corta", "Corta", { seconds: 5 })];
  const exec = async (_command: string, args: string[]) => {
    const out = args.at(-1)!;
    if (out.endsWith("analysis.f32")) {
      const bed = synthMusic("pulse", 120, 40_000);
      const ratio = SOUND_RATE / ANALYSIS_RATE;
      writeFileSync(out, Buffer.from(Float32Array.from({ length: Math.floor(bed.length / ratio) }, (_, i) => bed[Math.floor(i * ratio)]!).buffer));
    } else if (out.endsWith(".f32.part")) writeFileSync(out, Buffer.from(new Float32Array(SOUND_RATE * 14).fill(0.1).buffer));
    else writeFileSync(out, "mp3");
    return { stdout: "", stderr: "" };
  };
  const wish = { kind: "pulse" as const, query: "Uno", free: true, durationMs: 12_000, plannedBpm: 124 };
  const youtube = (title = "Tema Famoso") => {
    const asked: string[] = [];
    return { asked, fetch: async ({ query }: { query: string }, dir: string) => (asked.push(query), writeFileSync(join(dir, "d.mp3"), "x"), { path: join(dir, "d.mp3"), title }) };
  };
  const setup = (download = async (url: string) => Buffer.from(url.slice(20, -4))) => {
    const source = youtube();
    const urls: string[] = [];
    return { source, urls, library: new MusicLibrary(temp(), source, exec, async (url) => (urls.push(url), download(url)), catalog) };
  };

  it("plays the chosen catalog song near the planned tempo and downloads it once", async () => {
    const { library, source, urls } = setup();
    const bed = await library.prepare(wish);
    expect(bed).toMatchObject({ title: "Uno", song: { id: "uno" } });
    expect(bed!.bpm).toBeGreaterThan(120);
    expect(bed!.bpm).toBeLessThan(131);
    expect(bed!.data.length).toBe(SOUND_RATE * 14);
    await library.prepare(wish);
    expect(urls).toHaveLength(1);
    expect(source.asked).toEqual([]);
    expect(musicNote(bed!, true)).toContain("uso comercial permitido");
  });

  it("prefers a favorite among alike songs and never plays one people do not want", async () => {
    const root = temp();
    const alike = [song("uno", "Uno"), song("dos", "Dos"), song("tres", "Tres")];
    const library = new MusicLibrary(root, youtube(), exec, async (url) => Buffer.from(url.slice(20, -4)), alike);
    const tastes = new SongTastes(root);
    tastes.set("tres", "favorite");
    expect((await library.prepare({ ...wish, query: "algo" }))!.title).toBe("Tres");
    tastes.set("uno", "hidden");
    expect(library.liked()).toEqual({ favorites: ["Tres"], hidden: ["Uno"] });
    expect((await library.prepare(wish))!.title).not.toBe("Uno");
    expect((await library.prepare({ ...wish, keep: true }))!.title).toBe("Uno");
  });

  it("never plays a file that is not the checked one: it goes on to the next song", async () => {
    const { library } = setup(async (url) => Buffer.from(url.includes("uno") ? "otra cosa" : "dos"));
    expect((await library.prepare(wish))?.title).toBe("Dos");
  });

  it("looks for a song outside the catalog only when it was asked for by name, and warns about its license", async () => {
    const { library, source } = setup();
    const bed = await library.prepare({ ...wish, query: "tema famoso", free: false });
    expect(source.asked).toEqual(["tema famoso"]);
    expect(musicNote(bed!, false)).toContain("no la uses en publicidad");
  });

  it("keeps the song of a video made before the catalog while nobody changes it", async () => {
    const { library } = setup();
    const old = { ...wish, query: "upbeat groove" };
    const folder = join(Reflect.get(library, "root") as string, createHash("sha256").update(JSON.stringify({ query: "upbeat groove", free: true })).digest("hex").slice(0, 24));
    mkdirSync(folder);
    writeFileSync(join(folder, "track.mp3"), "x");
    writeFileSync(join(folder, "meta.json"), JSON.stringify({ title: "Vieja", trackMs: 40_000, grid: { bpm: 120, beatMs: 500, downbeatMs: 0, barEnergy: Array(20).fill(1), confidence: 1 } }));
    expect((await library.prepare({ ...old, keep: true }))?.title).toBe("Vieja");
    expect((await library.prepare(old))?.song).toBeDefined();
  });

  it("ranks by words and mood, skips what is too short and changes the song that is being replaced", () => {
    const rank = (extra: object) => rankTracks({ ...wish, ...extra }, catalog).map((track) => track.id);
    expect(rank({ query: "funk con bajo" })[0]).toBe("dos");
    expect(rank({ query: "algo electronica" })).toEqual(["uno", "dos"]);
    expect(rank({ query: "algo electronica", avoid: "Uno" })[0]).toBe("dos");
  });
});

describe("the music catalog", () => {
  it("has songs for every mood, each with its author, its page and the print of its checked file", () => {
    for (const kind of ["pulse", "ambient", "tension", "bright", "minimal"]) expect(CATALOG.some((track) => track.kind === kind), kind).toBe(true);
    for (const key of ["id", "title", "url", "sha256"] as const) expect(new Set(CATALOG.map((track) => track[key])).size).toBe(CATALOG.length);
    for (const track of CATALOG) {
      expect(track.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect([track.url, track.page].every((link) => link.startsWith("https://"))).toBe(true);
      expect(track.title.length).toBeGreaterThanOrEqual(3);
    }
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
