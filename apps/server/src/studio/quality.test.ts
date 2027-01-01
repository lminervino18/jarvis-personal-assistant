import { describe, expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { StudioStore } from "./studio-store.js";
import { StudioPlan, StudioRequest } from "@jarvis/contracts";
import { critiquePlan } from "./critique.js";
import { pickTrack } from "./music-youtube.js";
import { applyRequest, longestIdle, planIssues, PROVISIONAL_STYLE } from "./plan.js";
import { planVideo, retryable } from "./planner.js";
import { reviewTwice, reviewVideo } from "./review.js";
import { matchSpeech, MIN_LIKENESS } from "./speech-check.js";
import { emptyStretches } from "./studio-render.js";
import { directedLines } from "./voice-direction.js";

const plan = StudioPlan.parse({
  title: "Reel",
  format: "vertical",
  style: PROVISIONAL_STYLE,
  audio: { voice: "natural" },
  scenes: ["uno", "dos", "tres"].map((id) => ({ id, name: id, durationMs: 2000, layers: [{ id: "t", type: "text", text: "Hola", size: 10 }], narration: { text: id, ...(id === "dos" ? { tone: "curioso" } : {}) } })),
});
const signal = new AbortController().signal;
const answers = (value: object) => ({ complete: async () => JSON.stringify(value) });
const review = (value: object) => reviewVideo(answers(value), { frames: [], plan, signal });

describe("the art director", () => {
  it("passes a video only with a good score and no grave problem", async () => {
    const issue = { scene: "uno", problem: "p", fix: "f" };
    expect(await review({ answers: { g1: "si", g2: "casi", e1: "si" }, issues: [{ ...issue, severity: "leve" }] })).toMatchObject({ ok: true, score: 88, scores: { gancho: 7.5, estetica: 10 } });
    expect(await review({ answers: { g1: "si", e1: "si" }, issues: [{ ...issue, severity: "grave" }] })).toMatchObject({ ok: false, score: 100 });
    expect(await review({ answers: { g1: "no", e1: "si" }, issues: [] })).toMatchObject({ ok: false, score: 50 });
  });

  it("shows the reviewer what the client asked for", async () => {
    let prompt = "";
    await reviewVideo({ complete: async (request) => ((prompt = request.prompt), JSON.stringify({ answers: { g1: "si" } })) }, { frames: [], plan, request: "cerrá con @estudio.ejemplo", signal });
    expect(prompt).toContain("cerrá con @estudio.ejemplo");
  });

  it("averages two looks and keeps a grave problem only one saw when the pictures confirm it", async () => {
    const grave = { scene: "dos", problem: "falta el subtítulo", fix: "f", severity: "grave" };
    const twice = async (check: string) => {
      const looks = [{ answers: { g1: "casi" }, issues: [grave] }, { answers: { g1: "si" }, issues: [] }].map((look) => JSON.stringify(look));
      return reviewTwice({ complete: async (request) => (request.system.includes("Verificás reclamos") ? check : looks.shift()!) }, { frames: [], plan, signal });
    };
    expect(await twice('{"ciertos": []}')).toMatchObject({ ok: true, score: 75, issues: [] });
    expect(await twice('{"ciertos": [1]}')).toMatchObject({ ok: false, score: 75, issues: [grave] });
    expect(await twice("no puedo")).toMatchObject({ ok: false, issues: [grave] });
  });

  it("keeps a review with many or long complaints, the grave ones first", async () => {
    const issue = (severity: string) => ({ scene: "uno", problem: "p".repeat(900), fix: "f", severity });
    const verdict = await review({ answers: { g1: "si" }, issues: [...Array.from({ length: 14 }, () => issue("leve")), issue("grave")] });
    expect(verdict).toMatchObject({ ok: false, score: 100 });
    expect(verdict.issues).toHaveLength(12);
    expect(verdict.issues[0]).toMatchObject({ severity: "grave", problem: "p".repeat(400) });
  });

  it("does not take an empty answer as an approval", async () => {
    await expect(review({ answers: {}, issues: [] })).rejects.toThrow();
  });
});

describe("the critique of a plan", () => {
  it("asks for changes only when it found something", async () => {
    expect(await critiquePlan(answers({ issues: [] }), { request: "r", plan, signal })).toBeUndefined();
    expect(await critiquePlan(answers({ issues: [{ scene: "uno", problem: "gancho flojo", fix: "otra frase" }] }), { request: "r", plan, signal })).toContain("gancho flojo");
  });
});

describe("the voice", () => {
  it("is directed only where the intention changes, and comes back to normal", () => {
    expect(directedLines(plan.scenes, "conversacional").map((line) => line.direction)).toEqual([undefined, "curious", "natural, conversational"]);
    expect(directedLines(plan.scenes, "premium").map((line) => line.direction)).toEqual(["calm, elegant, assured", "curious", "calm, elegant, assured"]);
  });

  it("tells a script said from one with lost words", () => {
    expect(matchSpeech("Tu página web, lista.", "tu pagina web lista").likeness).toBe(1);
    const lost = matchSpeech("Tu página web, lista en dos semanas.", "warm calm tu página");
    expect(lost.likeness).toBeLessThan(MIN_LIKENESS);
    expect(lost.missing).toContain("semanas");
  });
});

describe("pickTrack", () => {
  it("takes the song that was named and not a mix or a lyrics video of it", () => {
    const track = (id: string, title: string, seconds = 120) => ({ id, title, channel: "x", seconds }) as Parameters<typeof pickTrack>[0][number];
    expect(pickTrack([track("a", "Tema 1 hour mix"), track("b", "Tema (lyrics)"), track("c", "Tema", 10), track("d", "Tema")], 20)?.id).toBe("d");
  });
});

describe("the length of a narrated plan", () => {
  const request = { request: "reel", reviewFirst: false, attachmentIds: [], useBrand: true, durationSeconds: 6 };

  it("counts what the voice will take, not what the scenes say", () => {
    const { warnings } = planIssues(plan, undefined, request);
    expect(warnings.some((warning) => warning.startsWith("Pediste 6 s"))).toBe(true);
    expect(warnings.some((warning) => warning.includes("«uno»: pasa muy rápido"))).toBe(true);
    const aired = { ...plan, scenes: plan.scenes.map((scene) => ({ ...scene, narration: { ...scene.narration!, holdMs: 1900 } })) };
    expect(planIssues(aired, undefined, request).warnings.filter((warning) => /Pediste|rápido/.test(warning))).toEqual([]);
    expect(retryable(planIssues(aired, undefined, request)).some((warning) => warning.includes("demasiado silencio"))).toBe(true);
    const told = { ...plan, scenes: plan.scenes.map((scene) => ({ ...scene, narration: { text: "Una frase con algo concreto que contar.", delayMs: 0, holdMs: 300 } })) };
    expect(planIssues(told, undefined, request).warnings.some((warning) => warning.includes("demasiado silencio"))).toBe(false);
  });

  it("keeps subtitles on a video with voice unless the request says otherwise", () => {
    const off = { ...plan, captions: { ...plan.captions, enabled: false } };
    expect(applyRequest(off, request).captions.enabled).toBe(true);
    expect(applyRequest(off, { ...request, request: "reel sin subtítulos" }).captions.enabled).toBe(false);
  });
});

describe("a deploy in the middle of a video", () => {
  it("puts it back at once, with its plan and without spending an attempt", () => {
    const store = new StudioStore(openMigratedDatabase(":memory:"));
    store.create({ request: { request: "reel", reviewFirst: false, attachmentIds: [], useBrand: true }, plan, review: false }, "Reel", "Ovante", new Date());
    for (let deploy = 0; deploy < 4; deploy += 1) {
      const version = store.claimNext(new Date(), 600_000)!;
      expect(version.plan?.title).toBe("Reel");
      expect(store.requeueWorking(new Date())).toBe(1);
      expect(store.stage(version.studioId, 1, "render", "x", 0.5, new Date(), 600_000)).toBe(false);
    }
  });
});

it("finds the stretches with nothing drawn, and lets an instant between scenes be", async () => {
  const edges = [5, 0, 0, 5, 0, 0, 0, 0, 0, 0, 5];
  const exec = async () => ({ stdout: edges.map((value) => `lavfi.signalstats.YAVG=${value}`).join("\n"), stderr: "" });
  expect(await emptyStretches(exec, "x.mp4", 0.5)).toEqual([{ fromMs: 400, ms: 600 }]);
});

it("cuts a long note of the plan instead of throwing the video away", () => {
  const long = StudioPlan.parse({ ...plan, notes: Array.from({ length: 10 }, () => "n".repeat(500)) });
  expect(long.notes).toHaveLength(8);
  expect(long.notes[0]).toHaveLength(200);
});

it("keeps a plan readable after the studio adds its own long remarks", async () => {
  const wordy = { ...plan, scenes: plan.scenes.map((scene) => ({ ...scene, layers: [{ id: "t", type: "text", text: "Un texto largo pegado al borde del cuadro", size: 10, y: 0.9 }] })) };
  const made = await planVideo({ complete: async () => JSON.stringify(wordy) }, { request: StudioRequest.parse({ request: "Un reel", format: "vertical" }), attachments: [], signal: new AbortController().signal });
  expect(made.plan.notes.length).toBeGreaterThan(0);
  expect(StudioPlan.parse(JSON.parse(JSON.stringify(made.plan)))).toEqual(made.plan);
});

describe("a scene where nothing happens", () => {
  const scene = (layers: object[], camera?: object) => StudioPlan.parse({ ...plan, scenes: [{ id: "uno", name: "Uno", durationMs: 9000, layers, ...(camera ? { camera } : {}) }] }).scenes[0]!;
  const text = { id: "t", type: "text", text: "Hola", size: 9 };

  it("is not saved by a slow zoom", () => {
    expect(longestIdle(scene([text], { zoom: [{ t: 0, v: 1 }, { t: 8000, v: 1.05 }] }), 9000, true)).toBe(9000);
  });

  it("is fine when things enter or move along the way", () => {
    expect(longestIdle(scene([text, { ...text, id: "b", fromMs: 4000 }, { ...text, id: "c", y: [{ t: 7000, v: 0.3 }, { t: 7500, v: 0.5 }] }]), 9000, true)).toBe(4000);
  });
});
