import { describe, expect, it } from "vitest";
import { levelFix, levelOk, relevel } from "./media.js";

describe("level check and its repair", () => {
  it("accepts -14 LUFS with a true peak up to -1 dBTP and nothing else", () => {
    expect(levelOk({ integrated: -14, truePeak: -1.2 })).toBe(true);
    expect(levelOk({ integrated: -14, truePeak: -0.8 })).toBe(false);
    expect(levelOk({ integrated: -16, truePeak: -3 })).toBe(false);
    expect(levelOk({ integrated: -12, truePeak: -3 })).toBe(false);
  });

  it("lowers a peak that went over in the encode, keeping the loudness inside the range", () => {
    const fix = levelFix({ integrated: -14, truePeak: -0.8 }, 0);
    expect(fix).toEqual({ gainDb: -0.9 });
    expect(-14 + fix.gainDb).toBeGreaterThanOrEqual(-15.5);
    expect(-0.8 + fix.gainDb).toBeLessThanOrEqual(-1);
  });

  it("asks for more margin on the second attempt", () => {
    const first = levelFix({ integrated: -14, truePeak: -0.8 }, 0);
    const second = levelFix({ integrated: -14, truePeak: -0.8 }, 1);
    expect(second.gainDb).toBeLessThan(first.gainDb);
  });

  it("brings a quiet file up to -14 and holds the peak with a limiter when the gain alone cannot", () => {
    const fix = levelFix({ integrated: -20, truePeak: -2 }, 0);
    expect(fix.gainDb).toBe(6);
    expect(fix.limiter).toBeCloseTo(Math.pow(10, -1.5 / 20), 3);
  });

  it("re-encodes only the sound, with the gain and the limiter", async () => {
    const calls: string[][] = [];
    await relevel(async (_command, args) => (calls.push(args), { stdout: "", stderr: "" }), "in.mp4", { gainDb: -1, limiter: 0.84 }, "out.mp4");
    const args = calls[0] as string[];
    expect(args).toContain("copy");
    expect(args[args.indexOf("-af") + 1]).toBe("volume=-1dB,alimiter=limit=0.84:level=false,aresample=48000");
  });
});
