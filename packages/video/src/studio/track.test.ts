import { describe, expect, it } from "vitest";
import { captionGroups, captionLimits, groupAt, groupsToSrt } from "./captions.js";
import { contrastRatio, evalTrack, hash01, resolveColor } from "./track.js";

describe("evalTrack", () => {
  it("returns constants and the fallback", () => {
    expect(evalTrack(3, 500, 0)).toBe(3);
    expect(evalTrack(undefined, 500, 7)).toBe(7);
  });

  it("holds before the first key and after the last", () => {
    const track = [{ t: 100, v: 1 }, { t: 300, v: 3, ease: "linear" as const }];
    expect(evalTrack(track, 0, 0)).toBe(1);
    expect(evalTrack(track, 900, 0)).toBe(3);
  });

  it("blends with the easing of the key it leaves", () => {
    const track = [{ t: 0, v: 0, ease: "linear" as const }, { t: 1000, v: 10 }];
    expect(evalTrack(track, 250, 0)).toBeCloseTo(2.5);
    const eased = [{ t: 0, v: 0, ease: "in" as const }, { t: 1000, v: 10 }];
    expect(evalTrack(eased, 500, 0)).toBeLessThan(2);
  });

  it("is deterministic noise", () => {
    expect(hash01(5)).toBe(hash01(5));
    expect(hash01(5)).not.toBe(hash01(6));
  });
});

describe("colors", () => {
  const palette = { bg: "#000000", ink: "#ffffff", accent: "#ff0000", accent2: "#00ff00", paper: "#eeeeee" };
  it("resolves tokens and keeps hex", () => {
    expect(resolveColor("accent", palette)).toBe("#ff0000");
    expect(resolveColor("#123456", palette)).toBe("#123456");
    expect(resolveColor("none", palette)).toBe("transparent");
  });
  it("measures contrast", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 0);
  });
});

describe("captions", () => {
  const words = [
    { text: "Esto", fromMs: 0, toMs: 200 },
    { text: "es", fromMs: 200, toMs: 300 },
    { text: "todo.", fromMs: 300, toMs: 700 },
    { text: "Y", fromMs: 800, toMs: 900 },
    { text: "ahora", fromMs: 900, toMs: 1300 },
    { text: "sigue", fromMs: 2400, toMs: 2800 },
  ];
  it("closes a group at a sentence end or a pause", () => {
    const groups = captionGroups(words, captionLimits(false));
    expect(groups.map((g) => g.words.map((w) => w.text).join(" "))).toEqual(["Esto es todo.", "Y ahora", "sigue"]);
  });
  it("never leaves an article or a preposition hanging at a cut", () => {
    const text = "Desde un único panel, administrás todos los productos de tu negocio.";
    const timed = text.split(" ").map((word, i) => ({ text: word, fromMs: i * 320, toMs: i * 320 + 300 }));
    const groups = captionGroups(timed, captionLimits(true)).map((g) => g.words.map((w) => w.text).join(" "));
    expect(groups.join(" ")).toBe(text);
    expect(groups.every((group) => group.length <= 21)).toBe(true);
    expect(groups.slice(0, -1).some((group) => / (un|los|de|tu)$/.test(group))).toBe(false);
  });
  it("keeps the phrase until the next starts", () => {
    const groups = captionGroups(words, captionLimits(false));
    expect(groupAt(groups, 100)?.words[0]?.text).toBe("Esto");
    expect(groupAt(groups, 1900)).toBeUndefined();
  });
  it("writes SRT", () => {
    expect(groupsToSrt(captionGroups(words, captionLimits(false)))).toContain("00:00:00,000 --> 00:00:00,800");
  });
});
