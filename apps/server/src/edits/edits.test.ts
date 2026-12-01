import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { EditPlan } from "./edit-plan.js";
import { EditStore } from "./edit-store.js";
import type { Material } from "./material.js";
import { loudMoments, motionTrack, trustedWords } from "./analyze.js";
import { describeMaterial, planEdit } from "./planner.js";
import { PlanError } from "./resolve.js";

const sources = [{ kind: "attachment" as const, id: "a", name: "toma.mov" }];
const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 12, minute));

const plan = EditPlan.parse({ title: "Reel", clips: [{ id: "a", source: "v1", in: 0.9, out: 3 }], notes: ["Saqué los silencios"] });

describe("plan notes", () => {
  it("keeps the first eight and cuts long ones instead of rejecting a loaded plan", () => {
    const loaded = EditPlan.parse({ title: "Reel", clips: [{ id: "a", source: "v1", in: 0, out: 2 }], notes: Array.from({ length: 11 }, (_, index) => `nota ${index + 1} ${"x".repeat(400)}`) });
    expect(loaded.notes).toHaveLength(8);
    expect(loaded.notes[0]).toHaveLength(300);
    expect(loaded.notes[7]?.startsWith("nota 8")).toBe(true);
  });
});

describe("edit store", () => {
  it("takes a queued edit, follows its stages and shows it ready on the card", () => {
    const store = new EditStore(openMigratedDatabase(":memory:"));
    const created = store.create({ title: "Video editado", instructions: "un reel", sources }, at(0));
    const claimed = store.claimNext(at(1), 60_000);
    expect(claimed).toMatchObject({ editId: created.editId, status: "analyze", attempts: 1 });
    expect(store.claimNext(at(1), 60_000)).toBeUndefined();
    expect(store.stage(created.editId, 1, "render", 0.5, at(2), 60_000)).toBe(true);
    store.savePlan(created.editId, 1, plan, at(2));
    expect(store.finish(created.editId, 1, { durationMs: 2100, file: "/x/final.mp4", size: 10, notes: plan.notes, warnings: [], checks: [], renderSeconds: 9 }, at(3))).toBe(true);
    expect(store.card(created.editId)).toMatchObject({ kind: "edit", title: "Reel", status: "ready", portrait: true, durationMs: 2100, notes: ["Saqué los silencios"] });
  });

  it("cancels the version in progress when the owner asks for changes, keeping the files", () => {
    const store = new EditStore(openMigratedDatabase(":memory:"));
    const created = store.create({ title: "Video", instructions: "un reel", sources }, at(0));
    store.claimNext(at(1), 60_000);
    const revised = store.revise(created.editId, "más corto", [{ kind: "transfer", id: "t", name: "tema.mp3" }, ...sources], at(2));
    expect(revised).toMatchObject({ version: 2, status: "queued", changes: "más corto" });
    expect(store.version(created.editId, 1)?.status).toBe("cancelled");
    expect(store.stage(created.editId, 1, "render", 0.5, at(3), 60_000)).toBe(false);
    expect(store.get(created.editId)?.sources.map((source) => source.name)).toEqual(["toma.mov", "tema.mp3"]);
  });

  it("retries a crash once and then fails for good", () => {
    const store = new EditStore(openMigratedDatabase(":memory:"));
    const created = store.create({ title: "Video", instructions: "un reel", sources }, at(0));
    store.claimNext(at(1), 60_000);
    expect(store.fail(created.editId, 1, "se cortó", true, at(2))).toBe("queued");
    store.claimNext(at(3), 60_000);
    expect(store.fail(created.editId, 1, "se cortó", true, at(4))).toBe("failed");
  });
});

describe("transcription", () => {
  it("drops words squeezed together over music and keeps the ones said", () => {
    const squeezed = [2.62, 2.64, 2.66, 2.68].map((start, index) => ({ text: ["la", "primera", "vez", "que"][index] as string, start, end: start + 0.02 }));
    const said = [{ text: "hola", start: 5, end: 5.4 }];
    const { words, dropped } = trustedWords({ words: [...squeezed, ...said], segments: [] }, [[0, 10]]);
    expect(words.map((word) => word.text)).toEqual(["hola"]);
    expect(dropped).toHaveLength(4);
  });
});

describe("picture and sound cues", () => {
  it("finds the shout of a goal as a loud moment", () => {
    const rate = 1_000;
    const samples = new Float32Array(rate * 12).map((_, index) => (index > 8 * rate && index < 8.5 * rate ? 0.8 : 0.02) * Math.sin(index));
    const moments = loudMoments(samples, rate, 3, 0.25, 2);
    expect(moments).toHaveLength(1);
    expect(moments[0]).toBeGreaterThanOrEqual(8);
    expect(moments[0]).toBeLessThan(8.5);
  });

  it("follows where the play moves, weighting by how much moves", () => {
    const track = motionTrack([
      { t: 0, x: 0.2, y: 0.5, amount: 0.02 },
      { t: 0.5, x: 0.4, y: 0.5, amount: 0.02 },
      { t: 1, amount: 0.0001 },
      { t: 3, x: 0.8, y: 0.5, amount: 0.02 },
    ]);
    expect(track.map((point) => Number(point.x.toFixed(2)))).toEqual([0.3, 0.3, 0.8]);
  });
});

describe("planner", () => {
  const material: Material = {
    assets: [
      {
        id: "v1",
        kind: "video",
        name: "toma.mov",
        file: "/nowhere/toma.mov",
        sha256: "x",
        duration: 6,
        width: 1080,
        height: 1920,
        rotation: 0,
        hdr: false,
        hasAudio: true,
        words: [
          { text: "hola", start: 1, end: 1.4 },
          { text: "che", start: 1.5, end: 1.9 },
        ],
        speech: [[1, 1.9]],
        faces: [],
        flags: [],
      },
    ],
  };

  it("describes each file with what is said and when", () => {
    expect(describeMaterial(material)).toContain("v1 · video «toma.mov» · 0:06 (6.0 s) · 1080x1920 vertical");
    expect(describeMaterial(material)).toContain("[1.0–1.9] hola@1.00 che@1.50");
  });

  it("sends the problems back to the model until the plan can be made", async () => {
    const prompts: string[] = [];
    const answers = ['{"title":"x","clips":[{"id":"a","source":"v9","in":0,"out":1}]}', `Acá va: ${JSON.stringify(plan)}`];
    const run = async (_command: string, args: string[]) => {
      writeFileSync(args.at(-1) as string, "jpg");
      return { stdout: "", stderr: "" };
    };
    const scratch = mkdtempSync(join(tmpdir(), "jarvis-planner-"));
    const result = await planEdit(
      { run, scratch, complete: async (request) => (prompts.push(request.prompt), answers.shift() ?? "") },
      { instructions: "un reel", material, signal: new AbortController().signal },
    );
    rmSync(scratch, { recursive: true, force: true });
    expect(result.title).toBe("Reel");
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("«v9», que no es un video ni una foto del material");
  });

  it("gives up with the problems after a few tries", async () => {
    const run = async () => ({ stdout: "", stderr: "" });
    const failed = await planEdit({ run, scratch: "/tmp", complete: async () => "no sé" }, { instructions: "x", material: { assets: [] }, signal: new AbortController().signal }).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(PlanError);
  });
});
