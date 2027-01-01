import type { Layer, Scene } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import { bandConflicts, captionLane } from "./caption-lane.js";

const base = { durationMs: 4000, background: { kind: "solid", colors: ["bg"], angle: 180, stars: 0, grain: 0 }, cues: [], id: "a", name: "A" } as const;

function scene(layers: unknown[]): Scene {
  return { ...base, layers } as unknown as Scene;
}

const phone = (y: number): Layer => ({ id: "p", type: "device", device: "iphone", tone: "carbon", w: 46, y, x: 0.5, startFromMs: 0, notifications: [], shadow: true, statusBar: true }) as unknown as Layer;
const title = (y: number): Layer => ({ id: "t", type: "text", text: "Tu web contesta sola", size: 10, weight: 700, font: "display", color: "ink", align: "center", tracking: 0, uppercase: false, maxWidth: 0.88, reveal: "none", revealMs: 500, staggerMs: 40, shadow: false, wrap: true, highlight: "accent", y }) as unknown as Layer;

describe("captionLane", () => {
  const range = { fromMs: 300, toMs: 3500 };

  it("goes low in a vertical frame when nothing is there", () => {
    expect(captionLane(scene([title(0.2)]), 1080, 1920, "bottom", range)).toEqual({ y: 0.775, plate: false });
  });

  it("stays in its band when something only crosses it while it enters", () => {
    const sliding = { ...phone(0.4), y: [{ t: 0, v: 0.6 }, { t: 550, v: 0.4 }] } as unknown as Layer;
    expect(captionLane(scene([sliding]), 1080, 1920, "bottom", { fromMs: 0, toMs: 1800 })).toEqual({ y: 0.775, plate: false });
  });

  it("moves away from a phone that fills the lower half", () => {
    const lane = captionLane(scene([phone(0.62)]), 1080, 1920, "bottom", range);
    expect(lane.y).toBeLessThan(0.3);
    expect(lane.plate).toBe(false);
  });

  it("takes the free band between a title and a phone", () => {
    const lane = captionLane(scene([title(0.14), phone(0.72)]), 1080, 1920, "bottom", range);
    expect(lane.y).toBe(0.42);
  });

  it("falls back to a plate when the frame is full", () => {
    const lane = captionLane(scene([phone(0.5), { ...phone(0.5), id: "q", w: 90 }, title(0.5), title(0.7), title(0.2)]), 1080, 1920, "bottom", range);
    expect(lane.plate).toBe(true);
  });

  it("goes on top in a video made for ads, over a big phone that leaves through the bottom", () => {
    const phoneScene = scene([{ ...phone(0.62), w: 60 } as Layer]);
    expect(captionLane(phoneScene, 1080, 1920, "top", range)).toEqual({ y: 0.195, plate: false });
    expect(bandConflicts(phoneScene, 1080, 1920, range, "top")).toEqual([]);
    expect(bandConflicts(scene([title(0.2)]), 1080, 1920, range, "top")).toEqual(["t"]);
  });

  it("ignores what has not appeared yet", () => {
    const late = { ...phone(0.62), fromMs: 3900 } as Layer;
    expect(captionLane(scene([late]), 1080, 1920, "bottom", range).y).toBe(0.775);
  });
});

describe("bandConflicts", () => {
  const range = { fromMs: 300, toMs: 3500 };

  it("names the layers that stand in the captions' band", () => {
    expect(bandConflicts(scene([phone(0.62), title(0.14)]), 1080, 1920, range)).toEqual(["p"]);
    expect(bandConflicts(scene([phone(0.4), title(0.14)]), 1080, 1920, range)).toEqual([]);
  });
});
