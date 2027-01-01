import { describe, expect, it } from "vitest";
import { StudioPlan } from "@jarvis/contracts";
import { parseFitting } from "./fitting.js";
import { PROVISIONAL_STYLE } from "./plan.js";

const written = (layer: object, scene: object = {}) => ({ title: "Reel", format: "vertical", style: PROVISIONAL_STYLE, audio: {}, scenes: [{ id: "uno", name: "Uno", durationMs: 3000, layers: [{ id: "t", type: "text", text: "Hola", size: 6, ...layer }], ...scene }] });

describe("a plan with a value out of range", () => {
  it("takes the nearest one allowed", () => {
    const [scene] = parseFitting(StudioPlan, written({ maxWidth: 0.14, weight: 950, revealMs: 300.4 }, { name: "n".repeat(90) })).scenes;
    expect(scene!.layers[0]).toMatchObject({ maxWidth: 0.2, weight: 900, revealMs: 300 });
    expect(scene!.name).toHaveLength(60);
  });

  it("is still refused when the fix would change what people read, or there is none", () => {
    expect(() => parseFitting(StudioPlan, written({ text: "a".repeat(200) }))).toThrow();
    expect(() => parseFitting(StudioPlan, written({ maxWidth: "ancho" }))).toThrow();
  });
});
