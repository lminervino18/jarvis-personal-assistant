import { expect, it } from "vitest";
import { wordRuns } from "./layers.js";

it("keeps the letters of each word together and every space on its own", () => {
  const spaces = [..."te recuerdo ya"].map((ch) => ch === " ");
  expect(wordRuns(spaces)).toEqual([{ from: 0, to: 2 }, { from: 2, to: 3 }, { from: 3, to: 11 }, { from: 11, to: 12 }, { from: 12, to: 14 }]);
});
