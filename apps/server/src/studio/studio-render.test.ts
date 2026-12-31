import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import type { Exec } from "../videos/video-qa.js";
import { frozenStretches, masterMix, measureLoudness } from "./studio-render.js";

const dir = mkdtempSync(join(tmpdir(), "studio-master-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const run = promisify(execFile);
const exec: Exec = async (command, args) => run(command, args, { maxBuffer: 8 * 1024 * 1024 });
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

async function mastered(name: string, source: string): Promise<{ lufs: number; truePeakDb: number }> {
  const wav = join(dir, `${name}.wav`);
  await exec("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", source, "-ar", "48000", "-ac", "2", wav]);
  await masterMix(exec, wav);
  const aac = join(dir, `${name}.m4a`);
  await exec("ffmpeg", ["-v", "error", "-y", "-i", wav, "-c:a", "aac", "-b:a", "192k", aac]);
  return measureLoudness(exec, aac);
}

describe.skipIf(!hasFfmpeg)("master for social networks", () => {
  it("brings a quiet mix to the target loudness", async () => {
    const { lufs, truePeakDb } = await mastered("quiet", "aevalsrc='0.05*sin(2*PI*440*t)+0.03*sin(2*PI*180*t)':d=6:s=48000");
    expect(Math.abs(lufs + 14)).toBeLessThan(0.6);
    expect(truePeakDb).toBeLessThanOrEqual(-1);
  }, 30_000);

  it("holds loud hits over a quiet bed under -1 dBTP after the AAC copy", async () => {
    const { truePeakDb } = await mastered("hits", "aevalsrc='0.02*sin(2*PI*220*t)+0.6*sin(2*PI*900*t)*exp(-40*mod(t,1))':d=6:s=48000");
    expect(truePeakDb).toBeLessThanOrEqual(-1);
  }, 30_000);

  it("leaves silence alone", async () => {
    expect((await mastered("silence", "anullsrc=d=3:r=48000:cl=stereo")).lufs).toBeLessThan(-60);
  }, 30_000);
});

describe.skipIf(!hasFfmpeg)("frozen stretches", () => {
  it("finds a closing where nothing moves, and none where something does", async () => {
    const make = async (name: string, source: string) => {
      const file = join(dir, `${name}.mp4`);
      await exec("ffmpeg", ["-v", "error", "-y", "-filter_complex", source, "-map", "[v]", "-pix_fmt", "yuv420p", file]);
      return file;
    };
    const still = await make("still", "testsrc=s=160x90:r=15:d=2[a];color=c=brown:s=160x90:r=15:d=6[b];[a][b]concat=n=2:v=1[v]");
    const [frozen] = await frozenStretches(exec, still, 4);
    expect(frozen!.fromMs).toBeGreaterThan(1800);
    expect(frozen!.ms).toBeGreaterThan(5500);
    expect(await frozenStretches(exec, await make("moving", "testsrc=s=160x90:r=15:d=6[v]"), 4)).toEqual([]);
  }, 30_000);
});
