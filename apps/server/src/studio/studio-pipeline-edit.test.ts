import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { StudioPlan } from "@jarvis/contracts";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { applyEdits, DIRECT_EDIT } from "./edits.js";
import { PROVISIONAL_STYLE } from "./plan.js";
import type { PlannerDeps } from "./planner.js";
import { StudioPipeline } from "./studio-pipeline.js";
import { StudioStore, type StudioVersion } from "./studio-store.js";
import type { StudioNarration, VoiceEngine } from "./voice.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const plan = () =>
  StudioPlan.parse({
    title: "Reel",
    format: "vertical",
    style: PROVISIONAL_STYLE,
    audio: { voice: "natural" },
    scenes: [
      { id: "uno", name: "Uno", durationMs: 2000, layers: [{ id: "t", type: "text", text: "Hola", size: 10 }], narration: { text: "Hola a todos", delayMs: 100 } },
      { id: "dos", name: "Dos", durationMs: 3000, layers: [{ id: "t", type: "text", text: "Chau", size: 10 }], narration: { text: "Nos vemos pronto", delayMs: 100 } },
    ],
  });

type Voiced = { plan: StudioPlan; audio: { words: { fromMs: number; toMs: number }[] }[] };

function setup(planner?: PlannerDeps) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-edit-"));
  dirs.push(dir);
  const db = openMigratedDatabase(join(dir, "jarvis.db"));
  const store = new StudioStore(db);
  const spoken: string[] = [];
  const narrated = (text: string, startMs?: number): StudioNarration => {
    const path = join(dir, `${spoken.length}-${startMs ?? 0}.wav`);
    writeFileSync(path, "wav");
    return { path, durationMs: 1200, words: text.split(" ").map((word, index) => ({ text: word, fromMs: index * 300, toMs: index * 300 + 250 })), characters: text.length, cached: false, engine: "fake", ...(startMs !== undefined ? { takeStartMs: startMs } : {}) };
  };
  const engine: VoiceEngine = {
    id: "fake",
    voiceId: "v",
    model: "m",
    narrateScript: async (lines) => {
      spoken.push(lines.map((line) => line.text).join("|"));
      return lines.map(({ text }, index) => narrated(text, index * 2000));
    },
  };
  const log = { info: () => undefined, warn: () => undefined };
  const pipeline = new StudioPipeline({ db, store, attachments: new AttachmentStore(db, join(dir, "attachments")), voices: { choose: () => engine } as never, exec: (() => undefined) as never, bundleDir: dir, studioDir: join(dir, "studio"), log, wait: async () => undefined, ...(planner ? { planner } : {}) });
  const voice = (version: StudioVersion, vdir: string, p: StudioPlan, source?: unknown) => {
    mkdirSync(vdir, { recursive: true });
    return (pipeline as unknown as { voice(...args: unknown[]): Promise<Voiced> }).voice(version, p, vdir, { engine: "x", costUsd: 0 }, [], source);
  };
  const revise = (version: StudioVersion) => (pipeline as unknown as { revise(...args: unknown[]): Promise<StudioPlan> }).revise(version, { engine: "x", costUsd: 0 }, join(dir, "v2"));
  return { dir, store, spoken, voice, revise, pipeline };
}

const request: StudioVersion["request"] = { request: "reel", reviewFirst: false, attachmentIds: [], useBrand: true };
const claim = (store: StudioStore) => store.claimNext(new Date(), 600_000)!;
const finished = { files: {}, qa: { passed: true, checks: [] }, usage: { engine: "x", costUsd: 0 }, durationMs: 5000 };

describe("a direct edit in the pipeline", () => {
  it("records the whole script once, then only the changed scene with its neighbour for context", async () => {
    const { dir, store, spoken, voice } = setup();
    store.create({ request, plan: plan(), review: false }, "Reel", "Ovante", new Date());
    const first = claim(store);
    const studioDir = join(dir, "studio", first.studioId);
    const done = await voice(first, join(studioDir, "v1"), plan());
    expect(spoken).toEqual(["Hola a todos|Nos vemos pronto"]);

    store.finish(first.studioId, 1, finished, new Date());
    const edited = applyEdits(done.plan, [{ type: "narration", scene: "dos", text: "Nos vemos mañana" }]);
    store.revise(first.studioId, { request, plan: edited.plan, review: false, instruction: `${DIRECT_EDIT}: x`, parentVersion: 1, keep: ["uno"] }, new Date());
    const working = claim(store);
    const again = await voice(working, join(studioDir, "v2"), edited.plan);
    expect(spoken.slice(1)).toEqual(["Hola a todos|Nos vemos mañana"]);
    expect(again.plan.scenes[0]).toEqual(done.plan.scenes[0]);
    expect(again.audio[0]!.words).toEqual(done.audio[0]!.words);
  });

  it("records a scene again when asked, without touching the others", async () => {
    const { dir, store, spoken, voice } = setup();
    store.create({ request, plan: plan(), review: false }, "Reel", "Ovante", new Date());
    const first = claim(store);
    const studioDir = join(dir, "studio", first.studioId);
    const done = await voice(first, join(studioDir, "v1"), plan());
    store.finish(first.studioId, 1, finished, new Date());
    const edited = applyEdits(done.plan, [{ type: "voice", scene: "dos" }]);
    expect(edited.plan.scenes[1]!.narration!.take).toBe(1);
    store.revise(first.studioId, { request, plan: edited.plan, review: false, instruction: `${DIRECT_EDIT}: x`, parentVersion: 1, keep: ["uno"] }, new Date());
    const again = await voice(claim(store), join(studioDir, "v2"), edited.plan);
    expect(spoken).toHaveLength(2);
    expect(again.plan.scenes[0]).toEqual(done.plan.scenes[0]);
  });

  it("records nothing when only a text changed", async () => {
    const { dir, store, spoken, voice } = setup();
    store.create({ request, plan: plan(), review: false }, "Reel", "Ovante", new Date());
    const first = claim(store);
    const studioDir = join(dir, "studio", first.studioId);
    const done = await voice(first, join(studioDir, "v1"), plan());
    store.finish(first.studioId, 1, finished, new Date());
    const edited = applyEdits(done.plan, [{ type: "text", scene: "dos", layer: "t", text: "Hasta luego" }]);
    store.revise(first.studioId, { request, plan: edited.plan, review: false, instruction: `${DIRECT_EDIT}: x`, parentVersion: 1, keep: ["uno"] }, new Date());
    const working = claim(store);
    const again = await voice(working, join(studioDir, "v2"), edited.plan);
    expect(spoken).toHaveLength(1);
    expect(again.plan.scenes.map((scene) => scene.durationMs)).toEqual(done.plan.scenes.map((scene) => scene.durationMs));
  });

  it("mends one scene of a new video with the voice of the build it comes from, and never shorter than what is said", async () => {
    const { dir, store, spoken, voice } = setup();
    store.create({ request, plan: plan(), review: false }, "Reel", "Ovante", new Date());
    const first = claim(store);
    const folder = join(dir, "studio", first.studioId, "v1");
    const done = await voice(first, folder, plan());
    const shorter = { ...done.plan, scenes: done.plan.scenes.map((scene, index) => (index === 1 ? { ...scene, durationMs: 500 } : scene)) };
    const again = await voice(first, join(folder, "fix-1"), shorter, { folders: [folder], plan: done.plan });
    expect(spoken).toHaveLength(1);
    expect(again.plan.scenes[0]).toEqual(done.plan.scenes[0]);
    expect(again.plan.scenes[1]!.durationMs).toBeGreaterThanOrEqual(again.audio[1]!.words.at(-1)!.toMs);
  });

  it("records the whole voice again with another take when that is what was asked", async () => {
    const { dir, store, spoken, voice } = setup();
    store.create({ request, plan: plan(), review: false }, "Reel", "Ovante", new Date());
    const first = claim(store);
    const studioDir = join(dir, "studio", first.studioId);
    const done = await voice(first, join(studioDir, "v1"), plan());
    store.finish(first.studioId, 1, finished, new Date());
    const edited = applyEdits(done.plan, [{ type: "voice", profile: "energico", voiceId: "YLtqUTaEXb7a9MAYuJu4" }]);
    expect(edited).toMatchObject({ touched: ["uno", "dos"], voiceId: "YLtqUTaEXb7a9MAYuJu4", plan: { audio: { profile: "energico" } } });
    store.revise(first.studioId, { request, plan: edited.plan, review: false, instruction: `${DIRECT_EDIT}: x`, parentVersion: 1, keep: [] }, new Date());
    edited.plan.scenes[0]!.narration!.holdMs = 3600;
    const again = await voice(claim(store), join(studioDir, "v2"), edited.plan);
    expect(spoken).toEqual(["Hola a todos|Nos vemos pronto", "Hola a todos|Nos vemos pronto"]);
    expect(again.plan.scenes[0]!.durationMs - again.audio[0]!.words.at(-1)!.toMs).toBeLessThanOrEqual(1200);
  });

  it("keeps the voice of what a change in words did not touch", async () => {
    const { dir, store, spoken, voice } = setup();
    store.create({ request, plan: plan(), review: false }, "Reel", "Ovante", new Date());
    const first = claim(store);
    const studioDir = join(dir, "studio", first.studioId);
    const done = await voice(first, join(studioDir, "v1"), plan());
    store.savePlan(first.studioId, 1, done.plan, [], new Date());
    store.finish(first.studioId, 1, finished, new Date());
    store.revise(first.studioId, { request, review: false, instruction: "cambiá el final", parentVersion: 1 }, new Date());
    const changed = applyEdits(done.plan, [{ type: "narration", scene: "dos", text: "Nos vemos mañana" }]).plan;
    const again = await voice(claim(store), join(studioDir, "v2"), changed);
    expect(spoken).toHaveLength(2);
    expect(again.audio[0]!.words).toEqual(done.audio[0]!.words);
  });
});

describe("a change in words without quota", () => {
  const quota = Object.assign(new Error("quota exhausted"), { code: "quota_exceeded" });
  const asked = (planner: PlannerDeps) => {
    const kit = setup(planner);
    kit.store.create({ request, plan: plan(), review: false }, "Reel", "Ovante", new Date());
    const first = claim(kit.store);
    kit.store.savePlan(first.studioId, 1, plan(), [], new Date());
    kit.store.finish(first.studioId, 1, finished, new Date());
    kit.store.revise(first.studioId, { request, review: false, instruction: "cambiá el saludo", parentVersion: 1 }, new Date());
    return { ...kit, version: claim(kit.store) };
  };

  it("waits for the model and then makes only that change", async () => {
    const stages: string[] = [];
    let calls = 0;
    const kit = asked({
      complete: async () => {
        calls += 1;
        stages.push(kit.store.version(kit.version.studioId)!.stage);
        if (calls < 3) throw quota;
        return JSON.stringify({ edits: [{ do: "set", scene: "uno", layer: "t", props: { text: "Buenas" } }] });
      },
    });
    const { scenes } = await kit.revise(kit.version);
    expect(scenes[0]!.layers[0]).toMatchObject({ text: "Buenas" });
    expect(scenes[1]).toEqual(plan().scenes[1]);
    expect(stages.slice(0, 3)).toEqual(["Viendo qué hay que cambiar", "Esperando cupo de la IA: sigue solo", "Esperando cupo de la IA: sigue solo"]);
    expect(kit.store.version(kit.version.studioId)!.stage).toBe("Viendo qué hay que cambiar");
  });

  it("stops waiting when the video is cancelled, and never plans it from scratch for lack of quota", async () => {
    let calls = 0;
    const kit = asked({
      complete: async () => {
        calls += 1;
        if (calls === 2) kit.store.cancel(kit.version.studioId, 2, new Date());
        throw quota;
      },
    });
    await expect(kit.revise(kit.version)).rejects.toThrow("cancelled");
    expect(calls).toBe(2);
  });
});

describe("a script the model writes badly", () => {
  it("is asked for again from the queue, and nobody reads the technical reason", async () => {
    const { store, pipeline } = setup({ complete: async () => "{}" });
    const { studioId } = store.create({ request, review: false }, "Reel", "Ovante", new Date());
    const states: string[] = [];
    for (let version = claim(store); version; version = claim(store)) {
      await pipeline.run(version);
      states.push(store.version(studioId)!.status);
    }
    expect(states).toEqual(["queued", "queued", "failed"]);
    expect(store.version(studioId)!.error).toBe("Algo falló al hacer el video. Pedilo de nuevo.");
  });
});
