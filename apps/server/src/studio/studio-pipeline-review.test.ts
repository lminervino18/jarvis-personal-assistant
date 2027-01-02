import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioPlan } from "@jarvis/contracts";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { PROVISIONAL_STYLE } from "./plan.js";
import { snapToBeats } from "./music.js";
import { reviewMoments } from "./review-frames.js";
import { bestOfEach, editChecks, onlyLooks, samePicture, scenesToFix, silentGaps, StudioPipeline, tightened } from "./studio-pipeline.js";
import { StudioStore } from "./studio-store.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const plan = StudioPlan.parse({ title: "Reel", format: "vertical", style: PROVISIONAL_STYLE, audio: { voice: "none" }, scenes: [{ id: "uno", name: "Uno", durationMs: 2000, layers: [{ id: "t", type: "text", text: "Hola", size: 10 }] }] });
type Loop = { reviewLoop(...args: unknown[]): Promise<{ built: { tag: number }; checks: { name: string; ok: boolean }[]; score?: number }> };

const frame = (sceneId: string, atMs = 0) => ({ sceneId, atMs, path: `${sceneId}.jpg` });

function setup(scores: (number | undefined)[], failures: number[] = [], broken: number[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-review-"));
  dirs.push(dir);
  const db = openMigratedDatabase(join(dir, "jarvis.db"));
  const store = new StudioStore(db);
  store.create({ request: { request: "reel", reviewFirst: false, attachmentIds: [], useBrand: true }, plan, review: false }, "Reel", "Ovante", new Date());
  const version = store.claimNext(new Date(), 600_000)!;
  const wait = vi.fn(async () => undefined);
  const pipeline = new StudioPipeline({ db, store, attachments: new AttachmentStore(db, join(dir, "a")), voices: {} as never, planner: { complete: async () => "" }, exec: (async () => ({ stdout: "", stderr: "" })) as never, bundleDir: dir, studioDir: dir, wait, log: { info: () => undefined, warn: () => undefined } });
  const inner = pipeline as unknown as Record<string, unknown>;
  const scopes: { touched?: string[]; redesign: string[]; tried: number }[] = [];
  const looked: number[][] = [];
  const build = (tag: number) => ({ tag, plan, notes: [], states: [], final: join(dir, "final.mp4") });
  let made = 0;
  inner.inspect = async (_version: unknown, built: { tag: number }) => [{ name: "resolución", grave: true, ok: !failures.includes(built.tag), detail: "x" }];
  inner.judge = async (_version: unknown, _planner: unknown, built: { tag: number }) => {
    const score = scores[built.tag];
    return score === undefined ? undefined : { frames: [frame("uno", built.tag)], verdict: { ok: score >= 75, score, issues: score >= 75 ? [] : [{ scene: "uno", problem: "vacía", fix: "agrandar", severity: "leve" }] } };
  };
  inner.mend = async (_version: unknown, _planner: unknown, from: { frames: { atMs: number }[] }, scope: { touched?: string[]; redesign: string[] }, tried: Map<string, unknown[]>) => {
    scopes.push({ ...scope, tried: tried.get("uno")?.length ?? 0 });
    looked.push(from.frames.map((item) => item.atMs));
    if (broken.includes(scopes.length)) return undefined;
    return { built: build((made += 1)), edits: [{ do: "shift", scene: "uno", layer: "t", dx: 0, dy: 0.1 }] };
  };
  return { run: () => (pipeline as unknown as Loop).reviewLoop(version, build(0), dir, dir, { engine: "x", costUsd: 0 }), scopes, looked };
}

describe("the correction loop", () => {
  it("keeps mending on its own until the video passes", async () => {
    const { run, scopes } = setup([50, 60, 70, 82]);
    expect(await run()).toMatchObject({ built: { tag: 3 }, score: 82 });
    expect(scopes).toHaveLength(3);
  });

  it("retouches first, telling what was tried, and designs a scene again only when that did not help", async () => {
    const { run, scopes } = setup([60, 55, 58, 90]);
    expect((await run()).built.tag).toBe(3);
    expect(scopes).toEqual([
      { touched: ["uno"], redesign: [], tried: 0 },
      { touched: ["uno"], redesign: [], tried: 1 },
      { touched: ["uno"], redesign: ["uno"], tried: 2 },
    ]);
  });

  it("does not look again at a video when a correction could not be made", async () => {
    const { run, scopes } = setup([60, 90], [], [1]);
    expect((await run()).built.tag).toBe(1);
    expect(scopes).toHaveLength(2);
  });

  it("shows the one who corrects how the scene looks today", async () => {
    const { run, looked } = setup([50, 82]);
    await run();
    expect(looked).toEqual([[0]]);
  });

  it("mends a measured failure even when the pictures are fine", async () => {
    const { run, scopes } = setup([90, 88], [0]);
    expect((await run()).built.tag).toBe(1);
    expect(scopes[0]!.touched).toBeUndefined();
  });

  it("stops at its limit with the best one, and never calls it approved", async () => {
    const { run, scopes } = setup([50, 70, ...Array<number>(20).fill(60)]);
    const result = await run();
    expect(result.built.tag).toBe(1);
    expect(result.checks.at(-1)).toMatchObject({ ok: false, grave: true });
    expect(scopes).toHaveLength(19);
  });
});

describe("an approval", () => {
  const judged = async (answers: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-judge-"));
    dirs.push(dir);
    const db = openMigratedDatabase(join(dir, "jarvis.db"));
    const store = new StudioStore(db);
    const request = { request: "reel", reviewFirst: false, attachmentIds: [], useBrand: true };
    store.create({ request, plan, review: false }, "Reel", "Ovante", new Date());
    const prompts: string[] = [];
    const exec = async (_bin: string, args: string[]) => (writeFileSync(args.at(-1)!, "x"), { stdout: "", stderr: "" });
    const pipeline = new StudioPipeline({ db, store, attachments: new AttachmentStore(db, join(dir, "a")), voices: {} as never, planner: { complete: async () => "" }, exec: exec as never, bundleDir: dir, studioDir: dir, log: { info: () => undefined, warn: () => undefined } });
    const complete = async ({ prompt }: { prompt: string }) => (prompts.push(prompt), JSON.stringify({ answers: { g1: answers.shift()! } }));
    const built = { plan, final: join(dir, "final.mp4"), audio: [{ words: [] }] };
    const earlier = { verdict: { ok: false, score: 60, issues: [] }, changed: ["uno"] };
    const result = await (pipeline as unknown as { judge(...args: unknown[]): Promise<{ verdict: { ok: boolean } }> }).judge(store.claimNext(new Date(), 600_000), { complete }, built, join(dir, "look"), earlier);
    return { ok: result.verdict.ok, followed: prompts.map((prompt) => prompt.includes("Ya habías mirado")) };
  };

  it("after a correction is confirmed by a look from scratch", async () => {
    expect(await judged(["si", "si", "no", "no"])).toEqual({ ok: false, followed: [true, true, false, false] });
    expect(await judged(["si", "si", "si", "si"])).toMatchObject({ ok: true });
  });

  it("is not looked at again when the video still fails", async () => {
    expect(await judged(["no", "no"])).toEqual({ ok: false, followed: [true, true] });
  });
});

describe("a correction", () => {
  const scenes = (text: string) => StudioPlan.parse({ ...plan, scenes: ["uno", "dos", "tres"].map((id) => ({ id, name: id, durationMs: 2000, layers: [{ id: "t", type: "text", text: `${id} ${text}`, size: 10 }] })) });
  const chosen = (...issues: [string, "grave" | "leve"][]) => scenesToFix(StudioPlan.parse({ ...plan, scenes: ["uno", "dos", "tres", "cuatro"].map((id) => ({ id, name: id, durationMs: 2000 })) }), { ok: false, issues: issues.map(([scene, severity]) => ({ scene, severity, problem: "p", fix: "f" })) });

  it("only touches the scenes with a grave problem, or the whole video when it is of all of it", () => {
    expect(chosen(["dos", "grave"], ["tres", "leve"])).toEqual(["dos"]);
    expect(chosen(["todo", "grave"], ["dos", "grave"])).toBeUndefined();
  });

  it("retouches a few scenes at a time when nothing is grave", () => {
    expect(chosen(["uno", "leve"], ["dos", "leve"], ["tres", "leve"], ["cuatro", "leve"], ["cuatro", "leve"])).toEqual(["cuatro", "uno", "dos"]);
  });

  it("keeps the best look of each scene, so a worse try still adds what it did well", () => {
    const issue = (scene: string, severity: "grave" | "leve") => ({ scene, severity, problem: `${scene} ${severity}`, fix: "f" });
    const joined = bestOfEach(
      { plan: scenes("viejo"), verdict: { ok: false, score: 74, issues: [issue("uno", "leve"), issue("dos", "grave"), issue("tres", "leve")] }, frames: [frame("uno", 1), frame("dos", 1)] },
      { plan: scenes("nuevo"), verdict: { ok: false, score: 60, issues: [issue("uno", "grave"), issue("dos", "leve"), issue("tres", "leve")] }, frames: [frame("uno", 2), frame("dos", 2)] },
    );
    expect(joined.frames).toEqual([frame("uno", 1), frame("dos", 2)]);
    expect(joined.plan.scenes.map((scene) => (scene.layers[0] as { text: string }).text)).toEqual(["uno viejo", "dos nuevo", "tres viejo"]);
    expect(joined.verdict.issues.map((item) => item.problem)).toEqual(["uno leve", "tres leve", "dos leve"]);
  });

  it("does not forget a grave problem seen late in a scene nobody touched", () => {
    const issue = (scene: string, severity: "grave" | "leve") => ({ scene, severity, problem: `${scene} ${severity}`, fix: "f" });
    const before = scenes("igual");
    const after = { ...before, scenes: before.scenes.map((scene) => (scene.id === "uno" ? scenes("nuevo").scenes[0]! : scene)) };
    const joined = bestOfEach(
      { plan: before, verdict: { ok: false, score: 74, issues: [issue("uno", "leve"), issue("dos", "leve")] }, frames: [] },
      { plan: after, verdict: { ok: false, score: 82, issues: [issue("dos", "grave")] }, frames: [] },
    );
    expect(joined.plan.scenes[0]).toEqual(after.scenes[0]);
    expect(scenesToFix(joined.plan, joined.verdict)).toEqual(["dos"]);
  });
});

describe("an edit a person made by hand", () => {
  const spoken = (text: string, fromMs: number, title = "Hola") => StudioPlan.parse({ ...plan, scenes: [{ ...plan.scenes[0]!, durationMs: fromMs + 2000, narration: { text }, layers: [{ id: "t", type: "text", text: title, size: 10, fromMs, atWord: "hola" }] }] });

  it("does not put the picture on trial when only the voice is recorded again", () => {
    expect(samePicture(spoken("Hola a todos", 300), spoken("Hola a todos", 700))).toEqual(["uno"]);
    expect(samePicture(spoken("Hola a todos", 300), spoken("Hola a todos", 300, "Chau"))).toEqual([]);
  });

  it("does not put the picture on trial for another caption style, but it does when the captions move", () => {
    const before = spoken("Hola a todos", 300);
    expect(samePicture(before, { ...before, captions: { ...before.captions, style: "accent" } })).toEqual(["uno"]);
    expect(samePicture(before, { ...before, captions: { ...before.captions, position: "center" } })).toEqual([]);
  });

  it("can have the captions of an edited scene turned off, and nothing else of what is said", () => {
    const before = spoken("Hola a todos", 300);
    const fixed = { ...before, scenes: [{ ...before.scenes[0]!, captions: false, durationMs: 9000, narration: { ...before.scenes[0]!.narration!, text: "Otra" } }] };
    expect(onlyLooks(before, fixed, []).scenes[0]).toEqual({ ...before.scenes[0]!, captions: false });
    expect(onlyLooks(before, fixed, ["uno"]).scenes[0]).toEqual(before.scenes[0]);
  });

  it("is not stopped by what the picture already had, but it is by its voice", () => {
    const [idle, flow] = [{ name: "siempre pasa algo", ok: false, grave: true, scenes: ["uno"], detail: "" }, { name: "la voz corre seguida", ok: false, grave: true, scenes: ["uno"], detail: "" }];
    expect(editChecks([idle, flow], ["uno"]).map((check) => check.grave)).toEqual([false, true]);
    expect(editChecks([idle], []).map((check) => check.grave)).toEqual([true]);
  });
});

describe("silentGaps", () => {
  it("names the scenes that leave the voice silent before the next phrase, but not the closing", () => {
    const scenes = StudioPlan.parse({ ...plan, scenes: ["uno", "dos", "tres"].map((id) => ({ id, name: id, durationMs: 3000 })) }).scenes;
    const until = (toMs: number) => [{ text: "x", fromMs: 100, toMs }];
    expect(silentGaps(scenes, [until(800), until(2600), until(500)])).toEqual([{ id: "uno", ms: 2300 }]);
    expect(silentGaps(scenes, [until(800), [], until(500)])).toEqual([]);
  });
});

describe("tightened", () => {
  const until = (toMs: number) => [{ text: "x", fromMs: 100, toMs }];
  const layer = (fromMs: number) => ({ id: "t", type: "text", text: "Hola", size: 10, fromMs });
  const scenes = (...fromMs: number[]) => StudioPlan.parse({ ...plan, scenes: fromMs.map((from, index) => ({ id: `s${index}`, name: "s", durationMs: 7000, layers: [layer(from)] })) }).scenes;

  it("shortens a pause between phrases and a closing that has nothing left to say", () => {
    expect(tightened(scenes(0, 0), [until(2000), until(3000)]).map((scene) => scene.durationMs)).toEqual([3000, 4800]);
  });

  it("leaves pauses the check accepts also after the cuts move to the beats", () => {
    const words = [until(2000), until(2390), until(3000)];
    for (const beatMs of [469, 500, 571, 660]) {
      const paced = tightened(scenes(0, 0, 0), words);
      expect(silentGaps(snapToBeats({ ...plan, scenes: paced }, beatMs, [2100, 2490, 3100]).scenes, words)).toEqual([]);
    }
  });

  it("waits for what appears late, and leaves alone a scene that is already tight or before a silent one", () => {
    expect(tightened(scenes(4000, 0), [until(2000), until(5000)]).map((scene) => scene.durationMs)).toEqual([5200, 7000]);
    expect(tightened(scenes(0, 0), [until(2000), []]).map((scene) => scene.durationMs)).toEqual([7000, 7000]);
  });
});

describe("reviewMoments", () => {
  it("shows every scene, also in a long plan, and waits for a text to finish appearing", () => {
    const text = { id: "t", type: "text", text: "Se completa sola", size: 10, reveal: "chars-rise", fromMs: 1200, staggerMs: 40, revealMs: 400 };
    const long = StudioPlan.parse({ ...plan, scenes: Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, name: `s${i}`, durationMs: 3000, layers: [text] })) });
    const [opening, ...moments] = reviewMoments(long);
    expect(opening).toMatchObject({ sceneId: "s0", opening: true });
    expect(new Set(moments.map((moment) => moment.sceneId)).size).toBe(10);
    for (const [i, moment] of moments.entries()) expect(moment.atMs - i * 3000).toBeGreaterThanOrEqual(2200);
  });

  it("sees what crosses the frame on its way, and says what happened between stills", () => {
    const x = [{ t: 0, v: 0.27 }, { t: 900, v: 0.27 }, { t: 1800, v: 0.73 }];
    const y = [{ t: 900, v: 0.45 }, { t: 1350, v: 0.4 }, { t: 1800, v: 0.45 }];
    const layers = [{ id: "card", type: "shape", shape: "rect", w: 34, h: 16, x, y }, { id: "pedido", type: "text", text: "Pedido de clase", size: 4, x, y }, { id: "listo", type: "text", text: "¡Enviado!", size: 4, fromMs: 1800 }, { id: "entra", type: "text", text: "Hola", size: 4, y: [{ t: 0, v: 1.4 }, { t: 500, v: 0.5 }] }];
    const moments = reviewMoments(StudioPlan.parse({ ...plan, scenes: [{ id: "viaje", name: "Viaje", durationMs: 4200, layers }] })).filter((moment) => !moment.opening);
    const passing = moments.filter((moment) => moment.moving);
    expect(passing).toMatchObject([{ moving: "«Pedido de clase», de izquierda a derecha" }]);
    expect(passing[0]!.atMs).toBeGreaterThan(1200);
    expect(passing[0]!.atMs).toBeLessThan(1500);
    expect(moments.flatMap((moment) => moment.since ?? [])).toEqual(["«Pedido de clase» viajó de izquierda a derecha", "entró «¡Enviado!»"]);
  });

  it("never takes a still on the edge of a caption", () => {
    const spoken = StudioPlan.parse({ ...plan, captions: { enabled: true }, scenes: [{ id: "uno", name: "Uno", durationMs: 5000 }] });
    for (let end = 2500; end < 4700; end += 50) {
      const moments = reviewMoments(spoken, [[{ text: "Hola", fromMs: 100, toMs: 900 }, { text: "Juan.", fromMs: 900, toMs: end }]]);
      for (const { atMs, caption } of moments) if (caption !== undefined) expect(caption === "" ? atMs - end - 250 : end + 250 - atMs).toBeGreaterThanOrEqual(140);
      expect(moments.some((moment) => moment.caption)).toBe(true);
    }
  });

  it("looks at a spoken scene while its caption is on, and says where none belongs", () => {
    const spoken = StudioPlan.parse({ ...plan, captions: { enabled: true }, scenes: [{ id: "uno", name: "Uno", durationMs: 4000 }, { id: "dos", name: "Dos", durationMs: 4000, captions: false }] });
    const words = [{ text: "Hola", fromMs: 100, toMs: 500 }, { text: "Juan.", fromMs: 500, toMs: 900 }];
    const moments = reviewMoments(spoken, [words, words]);
    const first = moments.filter((moment) => moment.sceneId === "uno" && !moment.opening);
    expect(first[0]).toMatchObject({ caption: "Hola Juan." });
    expect(first[0]!.atMs).toBeLessThan(1200);
    expect(first.at(-1)).toMatchObject({ caption: "" });
    expect(moments.filter((moment) => moment.sceneId === "dos").every((moment) => moment.caption === "")).toBe(true);
    expect(reviewMoments(spoken).every((moment) => moment.caption === undefined)).toBe(true);
  });
});
