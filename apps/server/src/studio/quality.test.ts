import { describe, expect, it } from "vitest";
import { StudioPlan } from "@jarvis/contracts";
import { critiquePlan } from "./critique.js";
import { pickTrack } from "./music-youtube.js";
import { PROVISIONAL_STYLE } from "./plan.js";
import { reviewVideo } from "./review.js";
import { matchSpeech, MIN_LIKENESS } from "./speech-check.js";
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
    expect(await review({ scores: { gancho: 8, estetica: 9 }, issues: [{ ...issue, severity: "leve" }] })).toMatchObject({ ok: true, score: 85 });
    expect(await review({ scores: { gancho: 9, estetica: 9 }, issues: [{ ...issue, severity: "grave" }] })).toMatchObject({ ok: false, score: 90 });
    expect(await review({ scores: { gancho: 6, estetica: 7 }, issues: [] })).toMatchObject({ ok: false, score: 65 });
  });

  it("does not take an empty answer as an approval", async () => {
    await expect(review({ scores: {}, issues: [] })).rejects.toThrow();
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
  it("leaves calm tracks for the videos that ask for them", () => {
    const track = (id: string, title: string) => ({ id, title, channel: "x", seconds: 120 }) as Parameters<typeof pickTrack>[0][number];
    const results = [track("a", "Lofi chill beat no copyright"), track("b", "Upbeat pop no copyright")];
    expect(pickTrack(results, true, 20, "upbeat pop")?.id).toBe("b");
    expect(pickTrack([results[0]!], true, 20, "upbeat pop")?.id).toBe("a");
  });
});
