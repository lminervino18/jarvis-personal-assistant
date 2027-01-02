import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StudioPlan, type CompletionRequest } from "@jarvis/contracts";
import { planIssues, PROVISIONAL_STYLE } from "./plan.js";
import { CRAFT } from "./planner.js";
import { applyRetouches, NeedsReplan, lostQuotes, retouchPlan, type RetouchInput } from "./retouch.js";
import { settledVerdict, type ReviewVerdict } from "./review.js";
import { airToReach } from "./studio-pipeline.js";
import type { StudioNarration } from "./voice.js";

const phone = { id: "celu", type: "device", device: "iphone", w: 48, screen: "capture:turnos", x: 0.5, y: 0.4 };
const plan = (zoom?: number) =>
  StudioPlan.parse({
    title: "Reel",
    format: "vertical",
    style: PROVISIONAL_STYLE,
    audio: { voice: "none" },
    captures: [{ id: "turnos", source: { demo: "padel-reservas" }, viewport: "phone", durationMs: 4000 }],
    scenes: [
      { id: "uno", name: "Uno", durationMs: 2500, layers: [{ id: "t", type: "text", text: "Turnos", size: 10, x: 0.5, y: [{ t: 0, v: 0.3 }, { t: 400, v: 0.2, ease: "expo" }] }] },
      { id: "dos", name: "Dos", durationMs: 2500, layers: [{ ...phone, ...(zoom ? { zoom: [{ t: 0, v: 1 }, { t: 900, v: zoom }] } : {}) }], narration: { text: "Reservan solos." } },
    ],
  });
const all = { redesign: [] };

describe("retouches", () => {
  it("change only what they name", () => {
    const before = plan(1.5);
    const after = applyRetouches(before, [{ do: "set", scene: "dos", layer: "celu", props: { zoom: null, w: 56 } }], all);
    expect(after.scenes[0]).toEqual(before.scenes[0]);
    const { zoom, ...rest } = before.scenes[1]!.layers[0] as { zoom: unknown };
    expect(zoom).toBeDefined();
    expect(after.scenes[1]!.layers[0]).toEqual({ ...rest, w: 56 });
  });

  it("move a layer with its animation", () => {
    const [scene] = applyRetouches(plan(), [{ do: "shift", scene: "uno", layer: "t", dx: 0, dy: 0.1 }], all).scenes;
    expect((scene!.layers[0]!.y as { v: number }[]).map((key) => Number(key.v.toFixed(2)))).toEqual([0.4, 0.3]);
  });

  it("give a longer scene its time as air after the phrase", () => {
    const after = applyRetouches(plan(), [{ do: "set", scene: "dos", props: { durationMs: 3300 } }], all);
    expect(after.scenes[1]).toMatchObject({ durationMs: 3300, narration: { text: "Reservan solos.", holdMs: 800 } });
  });

  it("refuse the scenes that are fine and what a layer does not take", () => {
    const layers = [{ id: "t", type: "text" as const, text: "Otra", size: 10 }] as never;
    expect(() => applyRetouches(plan(), [{ do: "remove", scene: "uno", layer: "t" }], { touched: ["dos"], redesign: [] })).toThrow("ya está bien");
    expect(() => applyRetouches(plan(), [{ do: "set", scene: "dos", layer: "celu", props: { w: "ancho" } }], all)).toThrow();
    expect(() => applyRetouches(plan(), [{ do: "set", scene: "dos", props: { id: "tres" } }], all)).toThrow("no se puede cambiar");
    expect(applyRetouches(plan(), [{ do: "redesign", scene: "dos", layers }], { redesign: ["dos"] }).scenes[1]).toMatchObject({ narration: { text: "Reservan solos." }, durationMs: 2500 });
  });
});

describe("the one who retouches", () => {
  const input = (over: Partial<RetouchInput> = {}): RetouchInput => ({
    request: { request: "reel", reviewFirst: false, attachmentIds: [], useBrand: true },
    plan: plan(1.5),
    verdict: { ok: false, score: 60, issues: [{ scene: "dos", problem: "la pantalla está cortada", fix: "", severity: "grave" }] },
    frames: [],
    materials: { attachments: [] },
    touched: ["dos"],
    redesign: [],
    tried: new Map(),
    signal: new AbortController().signal,
    ...over,
  });

  it("gets back the retouches that leave the scene wrong, with the reason", async () => {
    const asked: CompletionRequest[] = [];
    const answers = ['{"edits":[{"do":"set","scene":"dos","layer":"celu","props":{"w":50}}]}', '{"edits":[{"do":"set","scene":"dos","layer":"celu","props":{"w":56,"zoom":null}}]}'];
    const { plan: fixed } = await retouchPlan({ complete: async (request) => (asked.push(request), answers[asked.length - 1]!) }, input());
    expect(asked[1]!.prompt).toContain("recorta los costados");
    expect(fixed.scenes[1]!.layers[0]).toMatchObject({ w: 56 });
    expect(asked[0]!.prompt).toContain("la pantalla está cortada");
    expect(asked[0]!.prompt).not.toContain('"id":"uno"');
  });

  it("does what a person asks for, also with the voice and the music, and leaves the rest", async () => {
    const before = { ...plan(), audio: { ...plan().audio, voice: "natural" as const } };
    const edits = [{ do: "edit", change: { type: "narration", scene: "dos", text: "Eligen el horario y listo." } }, { do: "edit", change: { type: "music", query: "happy funk instrumental" } }];
    let prompt = "";
    const { verdict, touched, ...asked } = input({ plan: before, asked: "Que la segunda diga otra cosa" });
    expect([verdict, touched]).toBeDefined();
    const { plan: after } = await retouchPlan({ complete: async (request) => ((prompt = request.prompt), JSON.stringify({ edits })) }, asked);
    expect(prompt).toContain("Que la segunda diga otra cosa");
    expect(after.scenes[0]).toEqual(before.scenes[0]);
    expect(after.scenes[1]!.narration!.text).toBe("Eligen el horario y listo.");
    expect(after.audio.music.query).toBe("happy funk instrumental");
  });

  it("asks for a new plan only when a person's change cannot be done otherwise", async () => {
    await expect(retouchPlan({ complete: async () => '{"replan":"es otro formato"}' }, input({ asked: "Pasalo a horizontal" }))).rejects.toThrow(NeedsReplan);
  });

  it("knows what was already tried", async () => {
    let prompt = "";
    const tried = new Map([["dos", [{ do: "shift" as const, scene: "dos", layer: "celu", dx: 0, dy: 0.07 }]]]);
    await retouchPlan({ complete: async (request) => ((prompt = request.prompt), '{"edits":[{"do":"set","scene":"dos","layer":"celu","props":{"zoom":1}}]}') }, input({ tried }));
    expect(prompt).toContain('"dy":0.07');
  });

  it("says how far a phone reaches into the subtitles, and leaves out that scene when it keeps covering them", async () => {
    const before = { ...plan(), audio: { ...plan().audio, voice: "natural" as const }, captions: { ...plan().captions, enabled: true } };
    const answer = JSON.stringify({ edits: [{ do: "set", scene: "uno", layer: "t", props: { text: "Canchas" } }, { do: "set", scene: "dos", layer: "celu", props: { y: 0.72 } }] });
    const asked: string[] = [];
    const { plan: after, edits } = await retouchPlan({ complete: async (request) => (asked.push(request.prompt), answer) }, input({ plan: before, touched: ["uno", "dos"] }));
    expect(asked[1]).toMatch(/«celu» tapa la franja de los subtítulos .* porque ocupa de y 0\.\d\d a \d\.\d\d/);
    expect(edits.map((edit) => edit.do === "set" && edit.scene)).toEqual(["uno"]);
    expect(after.scenes[1]).toEqual(before.scenes[1]);
    await expect(retouchPlan({ complete: async () => JSON.stringify({ edits: [{ do: "set", scene: "dos", layer: "celu", props: { y: 0.72 } }] }) }, input({ plan: before, touched: ["uno", "dos"] }))).rejects.toThrow("tapa la franja");
  });

  it("works with everything the video was made with: the brand, the files and what they look like", async () => {
    const dir = mkdtempSync(join(tmpdir(), "materials-"));
    const id = "11111111-1111-4111-8111-111111111111";
    writeFileSync(join(dir, "logo.jpg"), "foto");
    const materials = { brand: { name: "Marca", facts: ["El logo va en crema sobre café."], examples: [] }, attachments: [{ id, name: "logo-crema.png", kind: "image" as const }], pictures: [{ id, name: "logo-crema.png", path: join(dir, "logo.jpg") }], has: (item: string) => item === id };
    let asked: CompletionRequest | undefined;
    const edits = [{ do: "add", scene: "dos", layer: { id: "logo", type: "image", attachmentId: id, w: 20, x: 0.5, y: 0.1 } }, { do: "set", scene: "dos", layer: "celu", props: { zoom: null } }];
    const { plan: after } = await retouchPlan({ complete: async (request) => ((asked = request), JSON.stringify({ edits })) }, input({ materials }));
    rmSync(dir, { recursive: true });
    expect(asked!.prompt).toContain("El logo va en crema sobre café.");
    expect(asked!.prompt).toContain(`Imagen 1, la que lleva escrito abajo «1»: archivo ${id}`);
    expect(asked!.files).toHaveLength(1);
    expect(asked!.system).toContain(CRAFT);
    expect(after.scenes[1]!.layers.map((layer) => layer.id)).toEqual(["celu", "logo"]);
  });

  it("never changes what the client wrote between quotes, unless a person asks for it", async () => {
    const before = plan();
    const text = (value: string) => ({ ...before, scenes: before.scenes.map((scene, index) => (index === 0 ? { ...scene, layers: [{ id: "t", type: "text", text: value, size: 9 }] } : scene)) }) as unknown as StudioPlan;
    expect(lostQuotes("frase «¿Y si tenías una web?» y «otra cosa»", text("¿Y si tenías una web?"), text("¿Y si tenés una web?"))).toEqual(["¿Y si tenías una web?"]);
    expect(lostQuotes("frase «¿Y si tenías una web?»", text("¿Y si tenías una web?"), text("¿Y si tenías\nuna web?"))).toEqual([]);
  });

  it("leaves out what touches a good scene and keeps the rest of the correction", async () => {
    const answer = { edits: [{ do: "set", scene: "uno", layer: "t", props: { size: 20 } }, { do: "set", scene: "dos", layer: "celu", props: { zoom: null } }] };
    const { plan: fixed, edits } = await retouchPlan({ complete: async () => JSON.stringify(answer) }, input());
    expect(edits).toHaveLength(1);
    expect(fixed.scenes[0]).toEqual(plan(1.5).scenes[0]);
  });

  it("warns when a demo shows what the request forbids", () => {
    const warned = (request: string) => planIssues(plan(), undefined, { request, reviewFirst: false, attachmentIds: [], useBrand: true }).warnings.some((warning) => warning.includes("el pedido lo prohíbe"));
    expect(warned("Reel de turnos. Sin precios, plazos ni marcas reales.")).toBe(true);
    expect(warned("No aparece ninguna referencia al horario.")).toBe(true);
    expect(warned("Reel de turnos. Mostrá los precios y los horarios, sin robots.")).toBe(false);
  });

  it("gives up with a reason when no answer can be used", async () => {
    await expect(retouchPlan({ complete: async () => '{"edits":[{"do":"remove","scene":"dos","layer":"otra"}]}' }, input())).rejects.toThrow("no tiene una capa «otra»");
  });
});

it("warns when the zoom of a phone cuts the sides of its screen", () => {
  expect(planIssues(plan(1.5)).warnings.join()).toContain("recorta los costados");
  expect(planIssues(plan()).warnings.join()).not.toContain("recorta los costados");
});

it("keeps what was said of the scenes that did not change, and still hears a new grave problem", () => {
  const issue = (scene: string, problem: string, severity: "grave" | "leve") => ({ scene, problem, severity, fix: "" });
  const before: ReviewVerdict = { ok: false, score: 70, issues: [issue("uno", "viejo", "leve"), issue("dos", "cortado", "grave")] };
  const seen: ReviewVerdict = { ok: true, score: 80, issues: [issue("uno", "otro gusto", "leve")] };
  expect(settledVerdict(seen, { verdict: before, changed: ["dos"] }, ["uno", "dos"])).toMatchObject({ ok: true, issues: [{ problem: "viejo" }] });
  const worse = settledVerdict({ ...seen, issues: [issue("uno", "tapado", "grave")] }, { verdict: before, changed: ["dos"] }, ["uno", "dos"]);
  expect(worse).toMatchObject({ ok: false, issues: [{ problem: "tapado" }, { problem: "viejo" }] });
});

it("reaches the length that was asked with air after whole sentences only, never at the closing", () => {
  const scene = (id: string, text: string) => ({ id, name: id, durationMs: 2000, layers: [], cues: [], narration: { text, delayMs: 0 } }) as never;
  const scenes = [scene("a", "Una frase entera."), scene("b", "una que sigue"), scene("c", "y termina.")];
  const takes = [0, 2000, 4000].map((takeStartMs) => ({ takeStartMs, durationMs: 1800, words: [{ text: "x", fromMs: 0, toMs: 1500 }] }) as unknown as StudioNarration);
  const aired = airToReach(scenes, takes, [0, 1, 2], 7);
  expect(aired.map((item) => item.narration!.holdMs ?? 0)).toEqual([600, 0, 0]);
  expect(airToReach(scenes, takes, [0, 1, 2], 6)).toBe(scenes);
});
