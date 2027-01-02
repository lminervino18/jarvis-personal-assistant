import { Scene, StudioPalette } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import { captionColors, plateColor } from "./caption-colors.js";
import { fillerBands, outsideSafeArea, sceneClashes } from "./collisions.js";

const scene = (layers: unknown[]) => Scene.parse({ id: "uno", name: "Uno", durationMs: 4000, layers });
const clashes = (layers: unknown[]) => sceneClashes(scene(layers), 1080, 1920);
const title = { type: "text", id: "titulo", text: "Pagos pendientes", size: 6, x: 0.5, y: 0.3 };

describe("sceneClashes", () => {
  it("sees a label over a title", () => {
    expect(clashes([title, { type: "text", id: "etiqueta", text: "Vence hoy", size: 4, x: 0.66, y: 0.3 }])).toEqual(["«Pagos pendientes» y «Vence hoy» se pisan"]);
  });

  it("sees a panel that covers part of a text, and lets one behind it be", () => {
    const panel = { type: "shape", id: "panel", shape: "rect", w: 30, h: 10, x: 0.75, y: 0.3 };
    expect(clashes([title, panel])).toEqual(["«Pagos pendientes» queda tapado en parte por la forma «panel»"]);
    expect(clashes([{ ...panel, w: 80, x: 0.5 }, title])).toEqual([]);
  });

  it("sees a text wider than its box", () => {
    expect(clashes([{ type: "shape", id: "boton", shape: "rect", w: 20, h: 10, x: 0.5, y: 0.3 }, title])).toEqual(["«Pagos pendientes» se sale de la caja que tiene detrás"]);
  });

  it("ignores texts that are apart or do not share the screen", () => {
    const other = { type: "text", id: "otro", text: "Vence hoy", size: 4, x: 0.5 };
    expect(clashes([title, { ...other, y: 0.4 }])).toEqual([]);
    expect(clashes([{ ...title, toMs: 1500 }, { ...other, y: 0.3, fromMs: 1500 }])).toEqual([]);
  });
});

describe("outsideSafeArea", () => {
  const text = (y: number) => ({ ...title, y });
  it("names the texts the interface of the phone covers, with the zoom of the camera", () => {
    expect(outsideSafeArea(scene([text(0.1)]), 1080, 1920)).toEqual([]);
    expect(outsideSafeArea(scene([text(0.03)]), 1080, 1920)).toEqual(["Pagos pendientes"]);
    expect(outsideSafeArea(scene([text(0.9)]), 1080, 1920)).toEqual(["Pagos pendientes"]);
    expect(outsideSafeArea({ ...scene([text(0.1)]), camera: { zoom: 1.25 } }, 1080, 1920)).toEqual(["Pagos pendientes"]);
    expect(outsideSafeArea(scene([text(0.03)]), 1920, 1080)).toEqual([]);
  });

  it("is stricter with a video that can run as an ad", () => {
    expect([0.12, 0.3, 0.6, 0.7].map((y) => outsideSafeArea(scene([text(y)]), 1080, 1920, true).length)).toEqual([1, 0, 0, 1]);
  });
});

describe("captionColors", () => {
  const palette = StudioPalette.parse({ bg: "#5a3d2b", ink: "#ffffff", accent: "#c98a1b", accent2: "#6b1f35", paper: "#ece5d8" });
  const on = (color: string) => captionColors({ ...scene([]).background, colors: [color] }, palette);

  it("writes dark over a light background and light over a dark one", () => {
    expect(on("#ece5d8")).toMatchObject({ dark: true });
    expect(on("#5a3d2b")).toMatchObject({ dark: false, text: "#ffffff" });
  });

  it("uses the accent only where it reads", () => {
    expect(on("#000000").accent).toBe("#c98a1b");
    expect(on("#ece5d8").accent).toBe(on("#ece5d8").text);
  });

  it("makes the plate with the darkest color of the brand, and never with a light one", () => {
    expect(plateColor(palette)).toBe("#6b1f35");
    expect(plateColor({ bg: "#ffffff", ink: "#c98a1b", accent: "#ece5d8", accent2: "#ece5d8", paper: "#ffffff" })).toBe("#1d1916");
  });
});

it("finds the blocks that only fill the foot of the frame", () => {
  const block = { id: "base", type: "shape", shape: "rect", x: 0.5, y: 0.95, w: 110, h: 40 };
  const bands = (layer: object, [width, height] = [1080, 1920]) => fillerBands(scene([layer]), width!, height!);
  expect(bands(block)).toEqual(["base"]);
  expect(bands({ ...block, y: 0.9, h: 70 })).toEqual(["base"]);
  expect(bands({ ...block, w: 66, y: 0.7, h: 150 })).toEqual([]);
  expect(bands({ ...block, y: 0.5, h: 200 })).toEqual([]);
  expect(bands(block, [1920, 1080])).toEqual([]);
});
