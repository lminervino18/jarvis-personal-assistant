import { describe, expect, it } from "vitest";
import { EditPlan } from "./edit-plan.js";
import type { Asset, Material } from "./material.js";
import { alignMarkedText, cutWords, PlanError, resolvePlan, snapIn, snapOut } from "./resolve.js";

const said = "hola a todos hoy les cuento los datos del mes".split(" ");
const words = said.map((text, index) => ({ text, start: 1 + index * 0.5, end: 1.38 + index * 0.5 }));

function video(overrides: Partial<Asset> = {}): Asset {
  return {
    id: "v1",
    kind: "video",
    name: "toma.mov",
    file: "v1.mov",
    sha256: "x",
    duration: 10,
    width: 1080,
    height: 1920,
    rotation: 0,
    hdr: false,
    hasAudio: true,
    words,
    speech: [[1, 5.9]],
    faces: [],
    flags: [],
    ...overrides,
  };
}

function music(): Asset {
  const beats = Array.from({ length: 60 }, (_, index) => index * 0.5);
  return { ...video({ id: "m1", kind: "audio", name: "tema.mp3", width: 0, height: 0, words: [], speech: [], duration: 30 }), music: { bpm: 120, beats, drops: [8], sections: [], vocals: [] } };
}

const plan = (input: unknown) => EditPlan.parse(input);

describe("cuts", () => {
  it("moves a start out of a word and keeps 60 ms before the first word", () => {
    expect(snapIn(words, 1.1)).toBeCloseTo(0.94, 5);
    expect(snapIn(words, 1.3)).toBeCloseTo(1.44, 5);
    expect(snapIn(words, 1.47)).toBeCloseTo(1.44, 5);
  });

  it("moves an end out of a word and keeps 120 ms after the last word", () => {
    expect(snapOut(words, 1.3, 10)).toBeCloseTo(1.5, 5);
    expect(snapOut(words, 1.62, 10)).toBeCloseTo(1.5, 5);
    expect(snapOut(words, 1.39, 10)).toBeCloseTo(1.5, 5);
  });

  it("finds a word a cut goes through", () => {
    const problems = cutWords([{ asset: video(), in: 1.2, out: 3, joinsPrevious: false, joinsNext: false }]);
    expect(problems).toEqual([expect.stringContaining("«hola» queda cortada")]);
    expect(cutWords([{ asset: video(), in: 0.9, out: 3.5, joinsPrevious: false, joinsNext: false }])).toEqual([]);
  });

  it("joins two cuts of the same take so the voice flows and only the framing changes", () => {
    const resolved = resolvePlan(
      plan({
        title: "t",
        clips: [
          { id: "a", source: "v1", in: 0.9, out: 2.45 },
          { id: "b", source: "v1", in: 2.5, out: 4, framing: { mode: "center", zoom: 1.3 } },
        ],
      }),
      { assets: [video()] },
    );
    expect(resolved.pictures[0]?.to).toBe(resolved.pictures[1]?.from);
    expect(resolved.voice.map((part) => [part.fadeIn, part.fadeOut])).toEqual([
      [true, false],
      [false, true],
    ]);
  });
});

describe("anchors", () => {
  const material: Material = { assets: [video()] };

  it("places a graphic on the word that says it, wherever the cut moves it", () => {
    const resolved = resolvePlan(
      plan({
        title: "t",
        clips: [{ id: "a", source: "v1", in: 3.4, out: 6 }],
        graphics: [{ kind: "dato", text: "+40 %", at: "datos@4.5", until: "datos@4.5:end+0.5" }],
      }),
      material,
    );
    const graphic = resolved.timeline.graphics[0];
    expect(graphic?.from).toBe(Math.round((4.5 - 3.4) * 30));
    expect(graphic?.to).toBe(Math.round((4.88 + 0.5 - 3.4) * 30));
  });

  it("returns every point it cannot find, for the planner to fix", () => {
    expect(() =>
      resolvePlan(plan({ title: "t", clips: [{ id: "a", source: "v1", in: 1, out: 4 }], graphics: [{ kind: "texto", text: "x", at: "pizza@3" }] }), material),
    ).toThrow(PlanError);
    expect(() => resolvePlan(plan({ title: "t", clips: [{ id: "a", source: "v9", in: 1, out: 4 }] }), material)).toThrow(/v9/);
  });
});

describe("subtitles", () => {
  it("matches marked text to what is said, with highlights, enlarged words and extras", () => {
    const spoken = words.map((word) => ({ ...word }));
    const blocks = alignMarkedText("hola a *todos* | hoy les ^cuento^ {🔥}", spoken);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.words.map((word) => word.emphasis)).toEqual(["none", "none", "highlight"]);
    expect(blocks[1]?.words[2]).toMatchObject({ text: "cuento", emphasis: "big", from: 3.5 });
    expect(blocks[1]?.extra).toBe("🔥");
  });

  it("moves subtitles above a face low in the frame", () => {
    const faces = Array.from({ length: 60 }, (_, index) => ({ t: index / 6, x: 0.5, y: 0.72, w: 0.3, h: 0.2 }));
    const resolved = resolvePlan(plan({ title: "t", clips: [{ id: "a", source: "v1", in: 0.9, out: 6, framing: { mode: "center" } }], subtitles: { enabled: true } }), {
      assets: [video({ faces })],
    });
    expect(resolved.timeline.captions.length).toBeGreaterThan(0);
    expect(resolved.timeline.captions.every((caption) => caption.y < 0.5)).toBe(true);
    expect(resolved.srt).toContain("hola a todos");
  });
});

describe("beats", () => {
  it("moves a cut to the nearest half beat", () => {
    const resolved = resolvePlan(
      plan({
        title: "t",
        snapToBeat: true,
        clips: [
          { id: "a", source: "b1", in: 0, out: 1.38 },
          { id: "b", source: "b1", in: 5, out: 6.2 },
        ],
        music: [{ source: "m1" }],
      }),
      { assets: [video({ id: "b1", words: [], speech: [] }), music()] },
    );
    expect(resolved.pictures[0]?.to).toBeCloseTo(1.5, 5);
    expect(resolved.timeline.clips[1]?.from).toBe(45);
  });

  it("counts beats from the drop of the music", () => {
    const resolved = resolvePlan(
      plan({ title: "t", clips: [{ id: "a", source: "v1", in: 0.94, out: 9.5, mute: true }], music: [{ source: "m1" }], sfx: [{ kind: "impact", at: "beat:0" }, { kind: "pop", at: "beat:-2" }] }),
      { assets: [video(), music()] },
    );
    expect(resolved.sfx.map((effect) => effect.at)).toEqual([8, 7]);
  });
});
