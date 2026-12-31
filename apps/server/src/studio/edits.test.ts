import { describe, expect, it } from "vitest";
import { StudioPlan } from "@jarvis/contracts";
import { applyEdits, EditError, untouchedScenes } from "./edits.js";
import { PROVISIONAL_STYLE, sceneKey } from "./plan.js";

function plan(): StudioPlan {
  return StudioPlan.parse({
    title: "Prueba",
    format: "vertical",
    style: PROVISIONAL_STYLE,
    audio: { voice: "natural", music: { kind: "bright", query: "upbeat pop instrumental" } },
    captions: { enabled: true },
    scenes: [
      { id: "gancho", name: "Gancho", durationMs: 2000, layers: [{ id: "titulo", type: "text", text: "Tu negocio atiende solo", size: 10 }], narration: { text: "Hola, ¿cuántos mensajes perdés por día?", delayMs: 100 } },
      { id: "medio", name: "Medio", durationMs: 2000, layers: [{ id: "dato", type: "text", text: "Respondé en segundos", size: 8 }], narration: { text: "Con una automatización contestás al toque.", delayMs: 100 } },
      { id: "cierre", name: "Cierre", durationMs: 2000, layers: [{ id: "cta", type: "text", text: "Escribinos", size: 10 }] },
    ],
  });
}

const context = (p: StudioPlan) => ({ plan: p, words: [], assetDigests: {}, engine: "test" });

describe("direct edits", () => {
  it("changes one text and leaves the key of every other scene as it was", () => {
    const before = plan();
    const edited = applyEdits(before, [{ type: "text", scene: "medio", layer: "dato", text: "Contestá en segundos" }]);
    expect(edited.touched).toEqual(["medio"]);
    expect(untouchedScenes(before, edited)).toEqual(["gancho", "cierre"]);
    const keys = (p: StudioPlan) => p.scenes.map((scene) => sceneKey(scene, context(p)));
    const [a, b] = [keys(before), keys(edited.plan)];
    expect([a[0] === b[0], a[1] === b[1], a[2] === b[2]]).toEqual([true, false, true]);
    expect(before.scenes[1]!.layers[0]).toMatchObject({ text: "Respondé en segundos" });
  });

  it("changes the narration of one scene and reports it", () => {
    const edited = applyEdits(plan(), [{ type: "narration", scene: "gancho", text: "Hola, ¿cuántos clientes perdés por día?" }]);
    expect(edited.touched).toEqual(["gancho"]);
    expect(edited.summary[0]).toContain("narración de «gancho»");
  });

  it("moves the whole video when the music changes, but not when only its volume does", () => {
    const quiet = applyEdits(plan(), [{ type: "music", level: 0.2 }]);
    expect(quiet.musicChanged).toBe(false);
    expect(untouchedScenes(plan(), quiet)).toHaveLength(3);
    const other = applyEdits(plan(), [{ type: "music", query: "warm lofi chill hop instrumental" }]);
    expect(other.musicChanged).toBe(true);
    expect(untouchedScenes(plan(), other)).toEqual([]);
  });

  it("removes a scene but never the last one", () => {
    expect(applyEdits(plan(), [{ type: "remove", scene: "medio" }]).plan.scenes.map((scene) => scene.id)).toEqual(["gancho", "cierre"]);
    const single = StudioPlan.parse({ ...plan(), scenes: [plan().scenes[0]!] });
    expect(() => applyEdits(single, [{ type: "remove", scene: "gancho" }])).toThrow(EditError);
  });

  it("refuses what does not exist, what changes nothing and text that cannot be drawn", () => {
    expect(() => applyEdits(plan(), [{ type: "text", scene: "nada", layer: "x", text: "hola" }])).toThrow("No hay una escena");
    expect(() => applyEdits(plan(), [{ type: "text", scene: "gancho", layer: "titulo", text: "Tu negocio atiende solo" }])).toThrow("igual que antes");
    const slim = StudioPlan.parse({ ...plan(), scenes: [{ ...plan().scenes[0]!, layers: [{ id: "titulo", type: "text", text: "Hola", size: 40, maxWidth: 0.4 }] }] });
    expect(() => applyEdits(slim, [{ type: "text", scene: "gancho", layer: "titulo", text: "Anticonstitucionalmente" }])).toThrow("no entra");
  });

  it("will not touch the narration of a video without voice", () => {
    const silent = StudioPlan.parse({ ...plan(), audio: { voice: "none" } });
    expect(() => applyEdits(silent, [{ type: "narration", scene: "gancho", text: "algo" }])).toThrow("no tiene voz");
  });
});
