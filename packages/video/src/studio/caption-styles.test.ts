import { CaptionStyle } from "@jarvis/contracts";
import { expect, it } from "vitest";
import { captionBox, captionWord, keyWord, type CaptionLook } from "./caption-styles.js";

const look = (style: CaptionStyle, plate?: string): CaptionLook => ({ style, size: 60, colors: { text: "#fff", accent: "#f80", dark: false }, ...(plate ? { plate } : {}), fonts: { display: "Anton", body: "Inter" }, maxWidth: 900 });
const words = (text: string) => text.split(" ").map((word, i) => ({ text: word, fromMs: i * 300, toMs: i * 300 + 280 }));

it("leans on a figure or a long word, and on nothing when every word is short", () => {
  expect(keyWord(words("cobrás 3 señas"))).toBe(1);
  expect(keyWord(words("tus reservas solas"))).toBe(1);
  expect(keyWord(words("y ya está"))).toBe(-1);
});

it("draws the eight styles in different ways", () => {
  const moment = { said: true, active: true, key: true };
  const looks = CaptionStyle.options.map((style) => JSON.stringify([captionBox(look(style)), captionWord(look(style), moment), captionWord(look(style), { said: false, active: false, key: false })]));
  expect(new Set(looks).size).toBe(8);
  expect(captionWord(look("word"), { said: false, active: false, key: false }).opacity).toBe(0);
});

it("puts any style on the brand's plate when the scene is crowded", () => {
  for (const style of CaptionStyle.options) expect(captionBox(look(style, "#201010"))).toMatchObject({ background: "#201010" });
});
