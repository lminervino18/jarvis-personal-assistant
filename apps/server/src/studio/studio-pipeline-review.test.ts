import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioPlan } from "@jarvis/contracts";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { PROVISIONAL_STYLE } from "./plan.js";
import { reviewMoments } from "./review-frames.js";
import { bestOfEach, keepApproved, StudioPipeline } from "./studio-pipeline.js";
import { StudioStore } from "./studio-store.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const plan = StudioPlan.parse({ title: "Reel", format: "vertical", style: PROVISIONAL_STYLE, audio: { voice: "none" }, scenes: [{ id: "uno", name: "Uno", durationMs: 2000, layers: [{ id: "t", type: "text", text: "Hola", size: 10 }] }] });
type Loop = { reviewLoop(...args: unknown[]): Promise<{ built: { tag: number }; checks: { name: string; ok: boolean }[]; score?: number }> };

const frame = (sceneId: string, atMs = 0) => ({ sceneId, atMs, path: `${sceneId}.jpg` });

function setup(scores: (number | undefined)[], failures: number[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-review-"));
  dirs.push(dir);
  const db = openMigratedDatabase(join(dir, "jarvis.db"));
  const store = new StudioStore(db);
  store.create({ request: { request: "reel", reviewFirst: false, attachmentIds: [], useBrand: true }, plan, review: false }, "Reel", "Ovante", new Date());
  const version = store.claimNext(new Date(), 600_000)!;
  const wait = vi.fn(async () => undefined);
  const pipeline = new StudioPipeline({ db, store, attachments: new AttachmentStore(db, join(dir, "a")), voices: {} as never, planner: { complete: async () => "" }, exec: (async () => ({ stdout: "", stderr: "" })) as never, bundleDir: dir, studioDir: dir, wait, log: { info: () => undefined, warn: () => undefined } });
  const inner = pipeline as unknown as Record<string, unknown>;
  const instructions: string[] = [];
  const looked: number[][] = [];
  const build = (tag: number) => ({ tag, plan, notes: [], states: [], final: join(dir, "final.mp4") });
  let made = 0;
  inner.inspect = async (_version: unknown, built: { tag: number }) => [{ name: "resolución", grave: true, ok: !failures.includes(built.tag), detail: "x" }];
  inner.judge = async (_version: unknown, _planner: unknown, built: { tag: number }) => {
    const score = scores[built.tag];
    return score === undefined ? undefined : { frames: [frame("uno", built.tag)], verdict: { ok: score >= 75, score, issues: score >= 75 ? [] : [{ scene: "uno", problem: "vacía", fix: "agrandar", severity: "leve" }] } };
  };
  inner.plan = async (_version: unknown, _usage: unknown, feedback: { instruction: string; frames: { atMs: number }[] }) => (instructions.push(feedback.instruction), looked.push(feedback.frames.map((item) => item.atMs)), plan);
  inner.build = async () => build((made += 1));
  return { run: () => (pipeline as unknown as Loop).reviewLoop(version, build(0), dir, dir, { engine: "x", costUsd: 0 }), instructions, looked };
}

describe("the correction loop", () => {
  it("keeps mending on its own until the video passes", async () => {
    const { run, instructions } = setup([50, 60, 70, 82]);
    expect(await run()).toMatchObject({ built: { tag: 3 }, score: 82 });
    expect(instructions).toHaveLength(3);
  });

  it("designs the scenes again when a correction does not improve them", async () => {
    const { run, instructions } = setup([60, 55, 90]);
    expect((await run()).built.tag).toBe(2);
    expect(instructions.map((text) => text.includes("desde cero"))).toEqual([false, true]);
  });

  it("tells the next try what went wrong in the one that did not work", async () => {
    const { run, instructions } = setup([60, 55, 90], [1]);
    await run();
    expect(instructions.map((text) => text.includes("no repitas esto"))).toEqual([false, true]);
  });

  it("shows the one who corrects how the scene looks today", async () => {
    const { run, looked } = setup([50, 82]);
    await run();
    expect(looked).toEqual([[0]]);
  });

  it("mends a measured failure even when the pictures are fine", async () => {
    const { run, instructions } = setup([90, 88], [0]);
    expect((await run()).built.tag).toBe(1);
    expect(instructions[0]).toContain("resolución");
  });

  it("stops at its limit with the best one, and never calls it approved", async () => {
    const { run, instructions } = setup([50, 70, 60, 60, 60, 60, 60, 60, 60]);
    const result = await run();
    expect(result.built.tag).toBe(1);
    expect(result.checks.at(-1)).toMatchObject({ ok: false, grave: true });
    expect(instructions).toHaveLength(7);
  });
});

describe("a correction", () => {
  const scenes = (text: string) => StudioPlan.parse({ ...plan, scenes: ["uno", "dos", "tres"].map((id) => ({ id, name: id, durationMs: 2000, layers: [{ id: "t", type: "text", text: `${id} ${text}`, size: 10 }] })) });
  const texts = (...issues: [string, "grave" | "leve"][]) =>
    keepApproved(scenes("viejo"), scenes("nuevo"), { ok: false, issues: issues.map(([scene, severity]) => ({ scene, severity, problem: "p", fix: "f" })) }).scenes.map((scene) => (scene.layers[0] as { text: string }).text.split(" ")[1]);

  it("only touches the scenes with a grave problem", () => {
    expect(texts(["dos", "grave"], ["tres", "leve"])).toEqual(["viejo", "nuevo", "viejo"]);
  });

  it("improves the minor ones when nothing is grave, and the whole video when the problem is of all of it", () => {
    expect(texts(["tres", "leve"])).toEqual(["viejo", "viejo", "nuevo"]);
    expect(texts(["todo", "grave"], ["dos", "grave"])).toEqual(["nuevo", "nuevo", "nuevo"]);
  });

  it("retouches a few scenes at a time when nothing is grave", () => {
    const four = (text: string) => StudioPlan.parse({ ...plan, scenes: ["a", "b", "c", "d"].map((id) => ({ id, name: id, durationMs: 2000, layers: [{ id: "t", type: "text", text, size: 10 }] })) });
    const issues = ["a", "b", "c", "d", "d"].map((scene) => ({ scene, severity: "leve" as const, problem: "p", fix: "f" }));
    const result = keepApproved(four("viejo"), four("nuevo"), { ok: false, issues });
    expect(result.scenes.map((scene) => (scene.layers[0] as { text: string }).text)).toEqual(["nuevo", "nuevo", "viejo", "nuevo"]);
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
});

describe("reviewMoments", () => {
  it("shows every scene, also in a long plan, and waits for a text to finish appearing", () => {
    const text = { id: "t", type: "text", text: "Se completa sola", size: 10, reveal: "chars-rise", fromMs: 1200, staggerMs: 40, revealMs: 400 };
    const long = StudioPlan.parse({ ...plan, scenes: Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, name: `s${i}`, durationMs: 3000, layers: [text] })) });
    const moments = reviewMoments(long);
    expect(new Set(moments.map((moment) => moment.sceneId)).size).toBe(10);
    for (const [i, moment] of moments.entries()) expect(moment.atMs - i * 3000).toBeGreaterThanOrEqual(2200);
  });
});
