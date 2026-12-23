import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AttachmentStore } from "../src/attachments/attachment-store.js";
import { openMigratedDatabase } from "../src/db/database.js";
import { defaultExec } from "../src/videos/video-qa.js";
import { StudioPipeline } from "../src/studio/studio-pipeline.js";
import { logoComingSoonPlan, logoPlan, sampleRequest, samplePlan, type SampleName } from "../src/studio/studio-samples.js";
import { StudioStore, type StudioVersion } from "../src/studio/studio-store.js";
import { StudioVoices, voiceSettingsFromEnv } from "../src/studio/voice.js";

/**
 * Runs the studio's acceptance samples through the same store and pipeline the worker uses, on this machine,
 * and leaves the MP4s, the light copies and a measurement report in STUDIO_OUT.
 * Usage: ELEVENLABS_API_KEY=… ELEVENLABS_VOICE_ID=… VIDEO_BUNDLE_DIR=… STUDIO_OUT=… tsx scripts/studio-samples.ts [logo eclipse product edit]
 */
async function main(): Promise<void> {
  const out = resolve(process.env.STUDIO_OUT ?? "studio-out");
  mkdirSync(out, { recursive: true });
  const work = process.env.STUDIO_WORK ? resolve(process.env.STUDIO_WORK) : mkdtempSync(join(tmpdir(), "studio-"));
  mkdirSync(work, { recursive: true });
  const db = openMigratedDatabase(join(work, "jarvis.db"));
  const store = new StudioStore(db);
  const attachments = new AttachmentStore(db, join(work, "attachments"));
  const pipeline = new StudioPipeline({
    db,
    store,
    attachments,
    voices: new StudioVoices(voiceSettingsFromEnv(process.env), join(work, "voice")),
    exec: defaultExec,
    bundleDir: resolve(process.env.VIDEO_BUNDLE_DIR ?? "../../packages/video/dist/bundle"),
    studioDir: join(work, "studio"),
    concurrency: Number(process.env.STUDIO_CONCURRENCY ?? 2),
    log: { info: (data, message) => console.log(message, JSON.stringify(data)), warn: (data, message) => console.warn(message, JSON.stringify(data)) },
  });
  const wanted = (process.argv.slice(2).length > 0 ? process.argv.slice(2) : ["logo", "eclipse", "product", "edit"]) as SampleName[];
  const report: Record<string, unknown> = {};
  const finish = (name: string, version: StudioVersion) => {
    const done = store.version(version.studioId, version.version)!;
    const copy = (id: string | undefined, file: string) => {
      const stored = id ? attachments.read(id) : undefined;
      if (stored) writeFileSync(join(out, file), stored.data);
    };
    copy(done.files.full, `${name}.mp4`);
    copy(done.files.light, `${name}-liviano.mp4`);
    copy(done.files.thumbnail, `${name}.jpg`);
    copy(done.files.srt, `${name}.srt`);
    report[name] = { status: done.status, error: done.error, durationMs: done.durationMs, usage: done.usage, qa: done.qa, notes: done.notes, scenes: done.scenes, size: done.files.size };
    console.log(name, done.status, JSON.stringify(done.qa?.checks.filter((check) => !check.ok) ?? []), done.error ?? "");
  };
  const runNext = async (): Promise<StudioVersion> => {
    db.prepare("UPDATE studio_versions SET attempts = 0 WHERE status NOT IN ('ready', 'failed', 'cancelled')").run();
    const claimed = store.claimNext(new Date(Date.now() + 2 * 3600_000), 60 * 60_000);
    if (!claimed) throw new Error("nothing queued");
    await pipeline.run(claimed);
    return claimed;
  };
  const ids: Partial<Record<SampleName, string>> = {};
  for (const name of wanted) {
    if (name === "edit") {
      const logo = ids.logo ?? [...(await Promise.resolve(store.list(20)))].find((studio) => studio.title === "Lorenzo+Juan")?.id;
      if (!logo) throw new Error("the edit sample needs the logo sample first");
      const request = sampleRequest("edit");
      const previous = store.version(logo)!;
      const next = store.revise(logo, { request, plan: logoComingSoonPlan(), review: false, instruction: request.request, parentVersion: previous.version, keep: ["apertura", "ritmo"] }, new Date())!;
      const claimed = await runNext();
      finish("logo-v2-proximamente", claimed);
      copyFileSync(join(work, "studio", logo, "v1", "final.mp4"), join(out, "logo-v1-copia.mp4"));
      void next;
      continue;
    }
    const plan = name === "logo" ? logoPlan() : samplePlan(name);
    const resumed = store.list(50).find((studio) => studio.title === plan.title && studio.status !== "ready");
    const created = resumed ? { studioId: resumed.id } : store.create({ request: sampleRequest(name), plan, review: false }, plan.title, "Lorenzo", new Date());
    ids[name] = created.studioId;
    const claimed = await runNext();
    finish(name === "logo" ? "logo-v1" : name, claimed);
  }
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
  console.log(readFileSync(join(out, "report.json"), "utf8").length, "bytes of report; work dir", work);
  db.close();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
