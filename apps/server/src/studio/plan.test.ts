import { describe, expect, it } from "vitest";
import { StudioPlan } from "@jarvis/contracts";
import { applyRequest, frameMs, keepScenes, normalizePlan, planIssues, PROVISIONAL_STYLE, sceneKey, styleFromBrand, totalMs } from "./plan.js";

function plan(overrides: Partial<StudioPlan> = {}): StudioPlan {
  return StudioPlan.parse({
    title: "Prueba",
    format: "vertical",
    style: PROVISIONAL_STYLE,
    audio: {},
    scenes: [
      { id: "uno", name: "Uno", durationMs: 2000, layers: [{ id: "t", type: "text", text: "Hola", size: 10 }] },
      { id: "dos", name: "Dos", durationMs: 2000, layers: [{ id: "t", type: "text", text: "Chau", size: 10 }] },
    ],
    ...overrides,
  });
}

const context = (p: StudioPlan) => ({ plan: p, words: [], assetDigests: {}, engine: "test" });

describe("studio plan", () => {
  it("snaps durations to whole frames", () => {
    expect(frameMs(1010)).toBeCloseTo(1000, 0);
    const p = normalizePlan(plan({ scenes: [{ ...plan().scenes[0]!, durationMs: 2013 }] }));
    expect((p.scenes[0]!.durationMs / 1000) * 30).toBeCloseTo(Math.round((2013 / 1000) * 30), 5);
  });

  it("keeps ids unique", () => {
    const base = plan();
    const p = normalizePlan({ ...base, scenes: [base.scenes[0]!, { ...base.scenes[1]!, id: "uno" }] });
    expect(new Set(p.scenes.map((s) => s.id)).size).toBe(2);
  });

  it("rejects text too small for a phone and warns about low contrast", () => {
    const base = plan();
    const small = { ...base, scenes: [{ ...base.scenes[0]!, layers: [{ ...base.scenes[0]!.layers[0]!, size: 2.4 } as never] }] };
    expect(planIssues(small).errors.join()).toContain("celular");
    const dim = { ...base, scenes: [{ ...base.scenes[0]!, layers: [{ ...base.scenes[0]!.layers[0]!, color: "bg" } as never] }] };
    expect(planIssues(dim).warnings.join()).toContain("contraste");
  });

  it("reports a missing attachment and a wrong total", () => {
    const base = plan();
    const withImage = { ...base, scenes: [{ ...base.scenes[0]!, layers: [{ id: "i", type: "image", attachmentId: "11111111-1111-4111-8111-111111111111", w: 30 } as never] }] };
    expect(planIssues(withImage, { has: () => false }).errors.join()).toContain("no existe");
    expect(planIssues(base, undefined, { request: "x", durationSeconds: 30, reviewFirst: false, attachmentIds: [], useBrand: true }).warnings.join()).toContain("Pediste 30");
  });

  it("applies the owner's explicit choices", () => {
    const p = applyRequest(plan(), { request: "x", format: "horizontal", voice: "jarvis", captions: true, music: "pulse", reviewFirst: false, attachmentIds: [], useBrand: true });
    expect(p.format).toBe("horizontal");
    expect(p.audio.voice).toBe("jarvis");
    expect(p.audio.music.kind).toBe("pulse");
    expect(p.captions.enabled).toBe(true);
  });

  it("changes a scene key only when the scene changes", () => {
    const base = plan();
    const edited = plan({ scenes: [base.scenes[0]!, { ...base.scenes[1]!, name: "Dos", layers: [{ id: "t", type: "text", text: "Próximamente", size: 10 } as never] }] });
    expect(sceneKey(base.scenes[0]!, context(base))).toBe(sceneKey(edited.scenes[0]!, context(edited)));
    expect(sceneKey(base.scenes[1]!, context(base))).not.toBe(sceneKey(edited.scenes[1]!, context(edited)));
    const horizontal = plan({ format: "horizontal" });
    expect(sceneKey(base.scenes[0]!, context(base))).not.toBe(sceneKey(horizontal.scenes[0]!, context(horizontal)));
  });

  it("restores the scenes marked to keep", () => {
    const before = plan();
    const next = plan({ scenes: [{ ...before.scenes[0]!, durationMs: 9000 }, before.scenes[1]!] });
    const merged = keepScenes(before, next, ["uno"]);
    expect(merged.scenes[0]!.durationMs).toBe(2000);
    expect(totalMs(merged)).toBe(4000);
  });

  it("uses a provisional style until a brand sets its own", () => {
    expect(styleFromBrand(undefined).provisional).toBe(true);
    expect(styleFromBrand({ name: "X", facts: [], examples: [], tone: "cálido" }).provisional).toBe(true);
    const branded = styleFromBrand({ name: "X", facts: [], examples: [], palette: { accent: "#112233" } });
    expect(branded.provisional).toBe(false);
    expect(branded.palette.accent).toBe("#112233");
    expect(branded.palette.bg).toBe(PROVISIONAL_STYLE.palette.bg);
  });
});
