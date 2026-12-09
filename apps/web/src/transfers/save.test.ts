import { describe, expect, it } from "vitest";
import { LARGE_FILE_BYTES, planBatches } from "./save.js";
import { saveManyLabel } from "../ui/TransfersScreen.js";

const MB = 1024 * 1024;
const file = (size: number) => ({ size });

describe("saving several files on a phone", () => {
  it("keeps any number of photos in a single round", () => {
    const { batches, skipped } = planBatches(Array.from({ length: 30 }, () => file(4 * MB)));
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(30);
    expect(skipped).toEqual([]);
  });

  it("splits what would not fit in memory into rounds, in order, and leaves out a file too heavy for the phone", () => {
    const items = [file(140 * MB), file(120 * MB), file(100 * MB), file(LARGE_FILE_BYTES + 1), file(10 * MB)];
    const { batches, skipped } = planBatches(items);
    expect(batches.map((round) => round.map((item) => item.size / MB))).toEqual([[140, 120], [100, 10]]);
    expect(skipped).toEqual([items[3]]);
  });

  it("says in each step what the button does", () => {
    expect(saveManyLabel({ phase: "idle" }, 0, 0)).toBe("Elegí archivos");
    expect(saveManyLabel({ phase: "idle" }, 30, 90 * MB)).toBe("Guardar 30 en el teléfono (90 MB)");
    expect(saveManyLabel({ phase: "preparing", done: 11, total: 30, round: 1, rounds: 1 }, 30, 0)).toBe("Preparando 12 de 30…");
    expect(saveManyLabel({ phase: "ready", count: 30, round: 1, rounds: 1 }, 30, 0)).toBe("Listos: guardar 30");
    expect(saveManyLabel({ phase: "next", round: 2, rounds: 3 }, 30, 0)).toBe("Guardar tanda 2 de 3");
  });
});
