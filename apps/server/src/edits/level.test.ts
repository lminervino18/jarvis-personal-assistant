import { describe, expect, it } from "vitest";
import { describeUnresolved } from "./edit-pipeline.js";
import { faststart, levelFix, levelOk, normalizeFile, relevel, repairsFor } from "./media.js";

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

describe("repairs after the quality check", () => {
  const check = (name: string, ok: boolean) => ({ name, ok });

  it("picks what can be fixed on a finished file for each failed check", () => {
    expect(repairsFor([check("volumen", false), check("archivo", true)])).toEqual(["level"]);
    expect(repairsFor([check("archivo", false), check("volumen", false), check("arranca sin esperar", false)])).toEqual(["reencode", "level"]);
    expect(repairsFor([check("duración", false)])).toEqual(["reencode"]);
    expect(repairsFor([check("arranca sin esperar", false)])).toEqual(["faststart"]);
    expect(repairsFor([check("sin cuadros negros", false), check("subtítulos", false), check("originales intactos", false)])).toEqual([]);
    expect(repairsFor([check("volumen", true)])).toEqual([]);
  });

  it("re-encodes to exactly the size, fps and length the check asks for, with the index first", async () => {
    const calls: string[][] = [];
    const run = async (_command: string, args: string[]) => (calls.push(args), { stdout: "", stderr: "" });
    await normalizeFile(run, "in.mp4", { width: 1080, height: 1920, fps: 30, duration: 41.5 }, "out.mp4");
    const args = calls[0] as string[];
    expect(args[args.indexOf("-vf") + 1]).toContain("scale=1080:1920");
    expect(args[args.indexOf("-r") + 1]).toBe("30");
    expect(args[args.indexOf("-t") + 1]).toBe("41.500");
    expect(args).toContain("+faststart");
    await faststart(run, "in.mp4", "out.mp4");
    expect(calls[1]).toEqual(["-v", "error", "-y", "-i", "in.mp4", "-c", "copy", "-movflags", "+faststart", "out.mp4"]);
  });

  it("tells the owner what could not be fixed, and a changed original apart from polish", () => {
    const notes = describeUnresolved([
      { name: "volumen", ok: true, detail: "-14 LUFS" },
      { name: "sin cuadros negros", ok: false, detail: "en 0:12" },
      { name: "originales intactos", ok: false, detail: "cambiaron gol.mp4" },
    ]);
    expect(notes).toEqual(["No quedó perfecto: sin cuadros negros (en 0:12).", "Ojo con el material: un archivo original cambió mientras se editaba (cambiaron gol.mp4). Revisá que el video use lo que mandaste."]);
    expect(describeUnresolved([{ name: "volumen", ok: true, detail: "" }])).toEqual([]);
  });
});
