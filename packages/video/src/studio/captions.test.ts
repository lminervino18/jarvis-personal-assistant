import { expect, it } from "vitest";
import { captionGroups, captionLimits } from "./captions.js";

const captions = (text: string) => captionGroups(text.split(" ").map((word, i) => ({ text: word, fromMs: i * 400, toMs: i * 400 + 380 })), captionLimits(true)).map((group) => group.words.map((word) => word.text).join(" "));

it("leaves no loose quote when a quoted phrase is split, and keeps the ones that fit whole", () => {
  for (const caption of captions("Y al alumno le llega «Clase particular confirmada»: ya tiene su lugar.")) expect(caption.split("«").length).toBe(caption.split("»").length);
  expect(captions("Tocás «Pedir».")).toEqual(["Tocás «Pedir»."]);
});
