import { describe, expect, it } from "vitest";
import { StudioPlan, type BoardLayer, type StudioPlan as Plan } from "@jarvis/contracts";
import { boardTimes, lostMoments } from "@jarvis/video/studio";
import { applyEdits, untouchedScenes } from "./edits.js";
import { layerTexts } from "./layer-texts.js";
import { allowedAttachments, longestIdle, normalizePlan, planIssues, PROVISIONAL_STYLE, sceneKey } from "./plan.js";
import { applyRetouches, lostQuotes, type Retouch } from "./retouch.js";
import { reviewMoments } from "./review-frames.js";

const PHOTO = "6f2b1d3e-0c1a-4a55-9b1e-2f3c4d5e6f70";
const root = {
  k: "col",
  items: [
    { k: "text", t: "Tu {agenda} llena", size: 2.5 },
    { k: "image", attachmentId: PHOTO, grow: 1 },
    { k: "draw", box: [100, 100], items: [{ k: "circle", cx: 50, cy: 50, r: 40, fill: "accent", in: "turno" }, { k: "label", x0: 50, y0: 50, t: "18:30", size: 20 }] },
    { k: "screen", frame: "phone", header: "Tu barbería", blocks: [{ kind: "row", label: "Corte", value: "$ 9.000" }, { kind: "chips", options: ["18:00", "18:30"], picked: ["18:30"], on: "turno" }] },
  ],
};
const plan: Plan = normalizePlan(StudioPlan.parse({
  title: "Turnos",
  format: "vertical",
  style: PROVISIONAL_STYLE,
  audio: { voice: "natural" },
  scenes: ["uno", "dos"].map((id) => ({ id, name: id, durationMs: 4000, layers: [{ id: "board", type: "board", root }], narration: { text: "Cada turno se reserva solo desde el celular" } })),
}));
const board = (from: Plan, scene = 0) => from.scenes[scene]!.layers[0] as BoardLayer;
const texts = (from: Plan, scene = 0) => Object.fromEntries(layerTexts(board(from, scene)).map(({ layer, text }) => [text, layer]));
const key = (from: Plan, index: number) => sceneKey(from.scenes[index]!, { plan: from, words: [], assetDigests: {}, engine: "x" });
const edit = (layer: string, text: string) => applyEdits(plan, [{ type: "text", scene: "uno", layer, text }]);

describe("changing one part of a board", () => {
  it("offers each text as a person reads it", () => {
    expect(layerTexts(board(plan)).map(({ text }) => text)).toEqual(["Tu agenda llena", "18:30", "Tu barbería", "Corte", "$ 9.000", "18:00", "18:30"]);
    expect(Object.values(texts(plan)).every((address) => address.length <= 40)).toBe(true);
  });

  it("changes only that text and keeps the accent and the other scenes", () => {
    const edited = edit(texts(plan)["Tu agenda llena"]!, "Tu agenda completa");
    expect(board(edited.plan).root).toMatchObject({ items: [{ t: "Tu {agenda} completa" }, {}, {}, {}] });
    expect(untouchedScenes(plan, edited)).toEqual(["dos"]);
    expect(key(edited.plan, 1)).toBe(key(plan, 1));
    expect(key(edited.plan, 0)).not.toBe(key(plan, 0));
  });

  it("reaches the texts inside a screen, and a picked option stays picked", () => {
    const address = layerTexts(board(plan)).find(({ layer, text }) => text === "18:30" && layer.includes("-"))!.layer;
    expect(JSON.stringify(board(edit(address, "19:00").plan))).toContain('"options":["18:00","19:00"],"picked":["19:00"]');
  });

  it("changes the header of a screen", () => {
    expect(JSON.stringify(board(edit(texts(plan)["Tu barbería"]!, "Barbería Lucero").plan))).toContain('"header":"Barbería Lucero"');
  });

  it("says so when that text is not there", () => {
    expect(() => edit("board.nada", "x")).toThrow("no tiene un texto");
  });

  it("ties a moment to the word that took the place of the one it waited for", () => {
    const { plan: next } = applyEdits(plan, [{ type: "narration", scene: "uno", text: "Cada reserva entra sola desde el celular" }]);
    expect(lostMoments(board(next), [{ text: "reserva", fromMs: 300, toMs: 600 }])).toEqual([]);
  });

  it("retouches, adds and takes out a part by its id, and nothing else", () => {
    const id = (board(plan).root as { items: { id: string }[] }).items[0]!.id;
    const into = board(plan).root.id!;
    const apply = (...edits: Retouch[]) => board(applyRetouches(plan, edits, { redesign: [] })).root as { items: { id?: string; t?: string; size?: number }[] };
    expect(apply({ do: "part", scene: "uno", layer: "board", part: id, props: { size: 4 } }).items[0]).toMatchObject({ id, t: "Tu {agenda} llena", size: 4 });
    expect(apply({ do: "part-remove", scene: "uno", layer: "board", part: id }).items).toHaveLength(3);
    expect(apply({ do: "part-add", scene: "uno", layer: "board", into, before: id, item: { k: "text", t: "Nuevo" } }).items[0]).toMatchObject({ t: "Nuevo" });
    expect(() => apply({ do: "part-remove", scene: "uno", layer: "board", part: "nada" })).toThrow("no tiene una parte");
  });

  it("keeps what the client wrote between quotes", () => {
    const without = applyRetouches(plan, [{ do: "remove", scene: "uno", layer: "board" }, { do: "remove", scene: "dos", layer: "board" }], { redesign: [] });
    expect(lostQuotes("Cerrá con «Tu agenda llena»", plan, without)).toEqual(["Tu agenda llena"]);
  });
});

describe("checking a board", () => {
  it("knows its files and misses the ones that are not there", () => {
    expect(allowedAttachments({ request: "r", reviewFirst: false, attachmentIds: [], useBrand: true }, undefined, plan)).toEqual(new Set([PHOTO]));
    expect(planIssues(plan, { has: () => false }).errors.join()).toContain("no existe");
  });

  it("warns about a word nobody says and about a text that does not stand out", () => {
    const wrong = structuredClone(plan);
    Object.assign((board(wrong).root as { items: object[] }).items[0]!, { in: "mañana", color: "bg" });
    const warnings = planIssues(wrong).warnings.join();
    expect(warnings).toContain("espera la palabra «mañana»");
    expect(warnings).toContain("poco contraste");
    expect(planIssues(plan).warnings.join()).not.toContain("espera la palabra");
  });

  it("counts what enters with the voice as something that happens", () => {
    const words = [{ text: "turno", fromMs: 2000, toMs: 2300 }];
    expect(boardTimes(board(plan), words)).toEqual([1930, 1930]);
    expect(longestIdle(plan.scenes[0]!, 4000, words)).toBe(2070);
    const since = reviewMoments(plan, [words, words]).flatMap((moment) => moment.since ?? []);
    expect(since).toEqual([]);
  });

  it("draws a scene again when a word it waits for moves", () => {
    const keyAt = (fromMs: number) => sceneKey({ ...plan.scenes[0]!, captions: false }, { plan, words: [{ text: "turno", fromMs, toMs: fromMs + 200 }], assetDigests: {}, engine: "x" });
    expect(keyAt(300)).not.toBe(keyAt(900));
  });
});
