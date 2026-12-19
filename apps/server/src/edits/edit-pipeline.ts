import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, createReadStream, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import type { AttachmentStore } from "../attachments/attachment-store.js";
import type { Db } from "../db/database.js";
import { NOTIFICATION_TITLE } from "../push/notification.js";
import type { TransferStore } from "../transfers/transfer-store.js";
import { serveFolder } from "../videos/video-render.js";
import { Outbox } from "../worker/outbox.js";
import { analyzeAsset, trackFaces, trackMotion, type WordTranscriber } from "./analyze.js";
import { dbToGain, duckingGains, fadeEdges, MIX_RATE, mixInto, rmsDb, speechLevelDb, synthesizeSfx, toWav, type Span } from "./audio.js";
import { saveToTransfers } from "../transfers/transfer-output.js";
import { editInTransfers } from "./edit-files.js";
import { FORMATS, type EditPlan } from "./edit-plan.js";
import { EDIT_STAGE_STARTS, type EditResult, type EditSource, type EditStore, type EditVersion, type VideoEdit } from "./edit-store.js";
import type { Asset, Material } from "./material.js";
import { blackStretches, faststart, finalEncode, frameAt, indexFirst, levelFix, levelOk, logoCopy, loudness, normalizeFile, pcm, relevel, repairsFor, pictureProxy, previewCopy, stillProxy, voiceFilters, type Run } from "./media.js";
import { planEdit, type PlannerDeps } from "./planner.js";
import { renderEdit } from "./render.js";
import { PlanError, resolvePlan, type ResolvedEdit } from "./resolve.js";

export const EDIT_LEASE_MS = 20 * 60_000;
const RENDER_TIMEOUT_MS = 3 * 60 * 60_000;
const VOICE_LEVEL_DB = -20;

/** A failure the owner fixes by asking differently or sending other files; retrying would fail the same way. */
export class EditError extends Error {}

export interface EditPipelineDeps {
  db: Db;
  store: EditStore;
  attachments: AttachmentStore;
  transfers?: { store: TransferStore; dir: string };
  run: Run;
  transcriber?: WordTranscriber;
  complete: PlannerDeps["complete"];
  model?: string;
  /** Each edit keeps its copies, analysis and versions in `<editsDir>/<id>`. */
  editsDir: string;
  bundleDir: string;
  faces?: { script: string; model: string };
  /** The script that finds where things move, for clips that follow the action. */
  motionScript?: string;
  log: { info(data: object, message: string): void; warn(data: object, message: string): void };
  render?: typeof renderEdit;
  plan?: typeof planEdit;
  now?: () => Date;
}

interface MaterialCache {
  assets: Asset[];
  /** Source key («transfer:<id>») to asset id. */
  keys: Record<string, string>;
}

const sourceKey = (source: EditSource) => `${source.kind}:${source.id}`;

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function fileSlug(title: string): string {
  return (
    title
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "video"
  );
}

/** Turns a queued edit version into a finished, checked video: material, plan, picture, sound, render, checks. */
/** What the owner is told about the checks that could not be fixed; a changed original is told apart from polish. */
export function describeUnresolved(checks: EditResult["checks"]): string[] {
  return checks
    .filter((check) => !check.ok)
    .map((check) => (check.name === "originales intactos" ? `Ojo con el material: un archivo original cambió mientras se editaba (${check.detail}). Revisá que el video use lo que mandaste.` : `No quedó perfecto: ${check.name} (${check.detail}).`));
}

/** How many times a finished video that missed a check is corrected and checked again before it is delivered as it is. */
const REPAIR_ROUNDS = 3;

export class EditPipeline {
  private readonly now: () => Date;

  constructor(private readonly deps: EditPipelineDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  async run(version: EditVersion): Promise<void> {
    const { store, log } = this.deps;
    const edit = store.get(version.editId);
    if (!edit) return;
    const root = join(this.deps.editsDir, edit.id);
    const work = join(root, `v${version.version}`);
    const scratch = join(work, "tmp");
    mkdirSync(scratch, { recursive: true, mode: 0o700 });
    const started = Date.now();
    try {
      const material = await this.material(edit, version, root, scratch);
      if (!this.advance(version, "plan", EDIT_STAGE_STARTS.plan)) return;
      const plan = version.plan ?? (await this.plan(edit, version, material, scratch));
      store.savePlan(edit.id, version.version, plan, this.now());
      if (!this.advance(version, "prepare", EDIT_STAGE_STARTS.prepare)) return;
      await this.faces(plan, material);
      const resolved = resolvePlan(plan, material);
      writeFileSync(join(work, "timeline.json"), JSON.stringify(resolved.timeline));
      writeFileSync(join(work, "subtitles.srt"), resolved.srt);
      await this.pictures(version, resolved, material, plan, work);
      await this.mix(resolved, material, join(work, "mix.wav"), scratch);
      if (!this.advance(version, "render", EDIT_STAGE_STARTS.render)) return;
      await this.render(version, resolved, work, scratch);
      if (!this.advance(version, "verify", EDIT_STAGE_STARTS.verify)) return;
      const final = join(work, "final.mp4");
      await finalEncode(this.deps.run, { picture: join(work, "render.mov"), mix: join(work, "mix.wav"), fps: plan.fps }, final);
      const checks = await this.settle(final, work, resolved, plan, material, edit, version);
      const unresolved = describeUnresolved(checks);
      if (unresolved.length) log.warn({ editId: edit.id, version: version.version, unresolved: unresolved.length }, "edit delivered with checks it could not fix");
      const result = await this.keep(version, plan, resolved, material, work, final, checks, started, unresolved);
      if (store.finish(edit.id, version.version, result, this.now())) {
        if (this.deps.transfers) editInTransfers(store, this.deps.transfers, edit.id, this.now());
        this.notifyReady(edit.id, version.version, plan.title, result);
      }
      log.info({ editId: edit.id, version: version.version, seconds: result.renderSeconds, bytes: result.size }, "edit ready");
    } catch (error) {
      const message = error instanceof PlanError ? `No pude armar un plan que funcione: ${error.problems.slice(0, 4).join(" ")}` : error instanceof Error ? error.message : "error desconocido";
      const status = store.fail(edit.id, version.version, message, !(error instanceof PlanError || error instanceof EditError), this.now());
      log.warn({ editId: edit.id, version: version.version, status, err: message.slice(0, 300) }, "edit failed");
      if (status === "failed") this.notifyFailed(edit.id, version.version, store.version(edit.id, version.version)?.plan?.title ?? edit.title, message);
    } finally {
      for (const name of ["render.mov", "mix.wav", "fixed.mp4"]) rmSync(join(work, name), { force: true });
      rmSync(scratch, { recursive: true, force: true });
      for (const name of existsSync(work) ? readdirSync(work) : []) if (/^(clip-|logo-)/.test(name)) rmSync(join(work, name), { force: true });
    }
  }

  /**
   * A video is never thrown away over a check: what can be fixed on the finished file is fixed and
   * checked again, a few times; what still cannot be fixed is delivered with a warning for the owner.
   */
  private async settle(final: string, work: string, resolved: ResolvedEdit, plan: EditPlan, material: Material, edit: VideoEdit, version: EditVersion): Promise<EditResult["checks"]> {
    const { run, log } = this.deps;
    const size = FORMATS[plan.format];
    let checks = await this.verify(final, resolved, plan, material, edit);
    let lastFailed = "";
    for (let round = 0; round < REPAIR_ROUNDS; round += 1) {
      const repairs = repairsFor(checks);
      if (repairs.length === 0) break;
      const failedNow = checks.filter((check) => !check.ok).map((check) => check.name).join(",");
      if (failedNow === lastFailed && !repairs.includes("level")) break;
      lastFailed = failedNow;
      const fixed = join(work, "fixed.mp4");
      try {
        if (repairs.includes("reencode")) {
          await normalizeFile(run, final, { width: size.width, height: size.height, fps: plan.fps, duration: resolved.duration }, fixed);
          renameSync(fixed, final);
        }
        if (repairs.includes("level") || (repairs.includes("reencode") && !levelOk(await loudness(run, final)))) {
          await relevel(run, final, levelFix(await loudness(run, final), round), fixed);
          renameSync(fixed, final);
        }
        if (repairs.includes("faststart")) {
          await faststart(run, final, fixed);
          renameSync(fixed, final);
        }
      } catch (error) {
        log.warn({ editId: edit.id, version: version.version, round: round + 1, err: error instanceof Error ? error.message.slice(0, 200) : "error" }, "edit repair failed");
        break;
      }
      log.info({ editId: edit.id, version: version.version, round: round + 1, repairs }, "edit corrected after the quality check");
      try {
        checks = await this.verify(final, resolved, plan, material, edit);
      } catch {
        break;
      }
    }
    return checks;
  }

  private advance(version: EditVersion, status: "analyze" | "plan" | "prepare" | "render" | "verify", progress: number): boolean {
    return this.deps.store.stage(version.editId, version.version, status, progress, this.now(), EDIT_LEASE_MS);
  }

  /** Copies of the files, analyzed once: a revision only analyzes the files it adds. */
  private async material(edit: VideoEdit, version: EditVersion, root: string, scratch: string): Promise<Material> {
    const sources = join(root, "sources");
    mkdirSync(sources, { recursive: true, mode: 0o700 });
    const cachePath = join(root, "material.json");
    const cache: MaterialCache = existsSync(cachePath) ? (JSON.parse(readFileSync(cachePath, "utf8")) as MaterialCache) : { assets: [], keys: {} };
    for (const [index, source] of edit.sources.entries()) {
      if (cache.keys[sourceKey(source)]) continue;
      const copy = await this.ingest(source, sources);
      const asset = await analyzeAsset({ run: this.deps.run, scratch, ...(this.deps.transcriber ? { transcriber: this.deps.transcriber } : {}) }, { id: "nuevo", name: source.name, ...copy });
      const prefix = asset.kind === "video" ? "v" : asset.kind === "audio" ? "a" : "f";
      asset.id = `${prefix}${cache.assets.filter((other) => other.kind === asset.kind).length + 1}`;
      cache.assets.push(asset);
      cache.keys[sourceKey(source)] = asset.id;
      writeFileSync(cachePath, JSON.stringify(cache));
      this.advance(version, "analyze", 0.03 + (0.15 * (index + 1)) / edit.sources.length);
    }
    const used = new Set(edit.sources.map((source) => cache.keys[sourceKey(source)]));
    return { assets: cache.assets.filter((asset) => used.has(asset.id)) };
  }

  /** A read-only working copy of a file; the original in the chat or in Archivos is never touched. */
  private async ingest(source: EditSource, dir: string): Promise<{ file: string; sha256: string }> {
    const safe = `${source.kind}-${source.id}${extname(source.name).toLowerCase().replace(/[^.a-z0-9]/g, "")}`;
    const file = join(dir, safe);
    if (source.kind === "attachment") {
      const stored = this.deps.attachments.read(source.id);
      if (!stored) throw new EditError(`«${source.name}» ya no está entre los adjuntos: pedile al dueño que lo mande de nuevo.`);
      writeFileSync(file, stored.data, { mode: 0o400 });
      return { file, sha256: createHash("sha256").update(stored.data).digest("hex") };
    }
    const original = this.transferPath(source.id);
    if (!original) throw new EditError(`«${source.name}» ya no está en Archivos (se borra a las 24 horas): pedile al dueño que lo suba de nuevo.`);
    rmSync(file, { force: true });
    try {
      linkSync(original, file);
    } catch {
      copyFileSync(original, file);
      chmodSync(file, 0o400);
    }
    return { file, sha256: await hashFile(file) };
  }

  private transferPath(id: string): string | undefined {
    const transfers = this.deps.transfers;
    const transfer = transfers?.store.get(id, this.now());
    if (!transfers || !transfer) return undefined;
    const path = join(transfers.dir, transfer.uploadId);
    return existsSync(path) ? path : undefined;
  }

  private async plan(edit: VideoEdit, version: EditVersion, material: Material, scratch: string): Promise<EditPlan> {
    const previous = version.version > 1 ? (this.deps.store.latestReady(edit.id) ?? this.deps.store.version(edit.id, version.version - 1)) : undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15 * 60_000);
    try {
      return await (this.deps.plan ?? planEdit)(
        { run: this.deps.run, complete: this.deps.complete, scratch, ...(this.deps.model ? { model: this.deps.model } : {}) },
        { instructions: edit.instructions, material, ...(previous?.plan && version.changes ? { previous: { plan: previous.plan, changes: version.changes } } : {}), signal: controller.signal },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /** Follows faces, and the play in action clips, only in the stretches the plan uses. */
  private async faces(plan: EditPlan, material: Material): Promise<void> {
    const { faces, motionScript } = this.deps;
    for (const asset of material.assets.filter((candidate) => candidate.kind === "video")) {
      const clips = plan.clips.filter((clip) => clip.source === asset.id);
      const stretches = (action: boolean) => clips.filter((clip) => (clip.framing.mode === "action") === action && clip.framing.mode !== "fit").map((clip): Span => [clip.in, clip.out]);
      try {
        if (faces && stretches(false).length) asset.faces = await trackFaces(asset, stretches(false), faces.script, faces.model);
        if (motionScript && stretches(true).length) asset.motion = await trackMotion(asset, stretches(true), motionScript);
      } catch (error) {
        this.deps.log.warn({ asset: asset.id, err: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "picture tracking failed");
      }
    }
  }

  private async pictures(version: EditVersion, resolved: ResolvedEdit, material: Material, plan: EditPlan, work: string): Promise<void> {
    const size = FORMATS[plan.format];
    for (const [index, part] of resolved.pictures.entries()) {
      const asset = material.assets.find((candidate) => candidate.id === part.source) as Asset;
      const clip = resolved.timeline.clips[index];
      const zoom = Math.max(1, ...(clip?.zoom.map((key) => key.value) ?? [1]));
      const scale = part.fit ? Math.min(1.5, zoom) : Math.min(1, Math.max(size.width / asset.width, size.height / asset.height) * zoom);
      const base = part.fit ? size : asset;
      const width = Math.max(2, Math.round((base.width * scale) / 2) * 2);
      const height = Math.max(2, Math.round((base.height * scale) / 2) * 2);
      const out = join(work, part.file);
      if (part.still) await stillProxy(this.deps.run, { file: asset.file, look: part.look, width, height, fit: part.fit }, out);
      else await pictureProxy(this.deps.run, { file: asset.file, from: part.from, to: part.to, speed: part.speed, look: part.look, hdr: asset.hdr, width, height, fps: plan.fps, fit: part.fit }, out);
      if (!this.advance(version, "prepare", EDIT_STAGE_STARTS.prepare + (0.14 * (index + 1)) / resolved.pictures.length)) throw new Error("cancelled");
    }
    const logo = resolved.timeline.brand.logo;
    const logoAsset = plan.brand.logo ? material.assets.find((asset) => asset.id === plan.brand.logo) : undefined;
    if (logo && logoAsset) await logoCopy(this.deps.run, logoAsset.file, join(work, logo));
  }

  /** Voice leveled by what is said, music stepping aside when someone speaks, effects made by code. */
  private async mix(resolved: ResolvedEdit, material: Material, out: string, scratch: string): Promise<void> {
    const mix = new Float32Array(Math.ceil(resolved.duration * MIX_RATE) * 2);
    const assetOf = (id: string) => material.assets.find((asset) => asset.id === id) as Asset;
    for (const part of resolved.voice) {
      const asset = assetOf(part.source);
      const samples = await pcm(this.deps.run, asset.file, scratch, { rate: MIX_RATE, channels: 2, from: part.from, seconds: part.to - part.from, filters: voiceFilters(part.speed, asset.noiseFloorDb) });
      const speech = part.speech.map(([from, to]): Span => [from / part.speed, to / part.speed]);
      const level = speech.length ? speechLevelDb(samples, speech) : VOICE_LEVEL_DB;
      const gain = Math.max(-18, Math.min(18, VOICE_LEVEL_DB - level)) + part.gainDb;
      fadeEdges(samples, 0.008, part.fadeIn, part.fadeOut);
      mixInto(mix, samples, part.at, dbToGain(gain));
    }
    for (const part of resolved.music) {
      const asset = assetOf(part.source);
      const samples = await pcm(this.deps.run, asset.file, scratch, { rate: MIX_RATE, channels: 2, from: part.trackStart, seconds: part.seconds });
      const level = rmsDb(samples);
      const speech = resolved.speech.map(([from, to]): Span => [from - part.at, to - part.at]).filter(([, to]) => to > 0);
      const gains = duckingGains(samples.length / 2 / MIX_RATE, speech, part.levelDb, part.underVoiceDb);
      const normalize = dbToGain(Math.max(-24, Math.min(24, VOICE_LEVEL_DB - level)));
      const endsWithVideo = part.at + part.seconds >= resolved.duration - 0.1;
      const fadeIn = Math.max(1, Math.round(part.fadeIn * MIX_RATE));
      const fadeOut = Math.max(1, Math.round((part.fadeOut ?? (endsWithVideo ? 1.5 : 0.5)) * MIX_RATE));
      for (let frame = 0; frame < gains.length; frame += 1) {
        const fade = Math.min(1, (frame / fadeIn) ** 2, (gains.length - frame) / fadeOut);
        gains[frame] = (gains[frame] ?? 0) * normalize * fade;
      }
      mixInto(mix, samples, part.at, gains);
    }
    for (const effect of resolved.sfx) mixInto(mix, synthesizeSfx(effect.kind, effect.variant), effect.at, dbToGain(effect.gainDb));
    const peak = mix.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
    if (peak > 0.98) for (let index = 0; index < mix.length; index += 1) mix[index] = ((mix[index] ?? 0) * 0.98) / peak;
    writeFileSync(out, toWav(mix, MIX_RATE, 2));
  }

  private async render(version: EditVersion, resolved: ResolvedEdit, work: string, scratch: string): Promise<void> {
    const server = await serveFolder(work);
    try {
      let last = 0;
      await (this.deps.render ?? renderEdit)({
        bundleDir: this.deps.bundleDir,
        timeline: { ...resolved.timeline, assetBase: server.url },
        output: join(work, "render.mov"),
        timeoutMs: RENDER_TIMEOUT_MS,
        scratch,
        onProgress: (progress) => {
          if (progress - last < 0.03) return;
          last = progress;
          this.advance(version, "render", EDIT_STAGE_STARTS.render + progress * 0.38);
        },
        shouldStop: () => !this.deps.store.isWorking(version.editId, version.version),
      });
    } finally {
      await server.close();
    }
  }

  /** Checks the delivered file, not the intermediate, and that the originals are untouched. */
  private async verify(final: string, resolved: ResolvedEdit, plan: EditPlan, material: Material, edit: VideoEdit): Promise<EditResult["checks"]> {
    const run = this.deps.run;
    const checks: EditResult["checks"] = [];
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,profile,pix_fmt,width,height,r_frame_rate,avg_frame_rate,sample_rate", "-of", "json", final], 60_000);
    const probed = JSON.parse(stdout) as { format?: { duration?: string }; streams?: Record<string, string | number | undefined>[] };
    const video = probed.streams?.find((stream) => stream.codec_type === "video");
    const audio = probed.streams?.find((stream) => stream.codec_type === "audio");
    const size = FORMATS[plan.format];
    checks.push({
      name: "archivo",
      ok: video?.codec_name === "h264" && video.profile === "High" && video.pix_fmt === "yuv420p" && video.width === size.width && video.height === size.height && audio?.codec_name === "aac" && audio.sample_rate === "48000",
      detail: `${String(video?.codec_name)} ${String(video?.profile)} ${String(video?.pix_fmt)} ${String(video?.width)}x${String(video?.height)}, ${String(audio?.codec_name)} ${String(audio?.sample_rate)} Hz`,
    });
    checks.push({ name: "cuadros por segundo fijos", ok: video?.r_frame_rate === video?.avg_frame_rate, detail: String(video?.avg_frame_rate) });
    const duration = Number(probed.format?.duration ?? 0);
    checks.push({ name: "duración", ok: Math.abs(duration - resolved.duration) <= 0.2, detail: `${duration.toFixed(2)} s (esperado ${resolved.duration.toFixed(2)} s)` });
    const level = await loudness(run, final);
    checks.push({ name: "volumen", ok: levelOk(level), detail: `${level.integrated} LUFS, pico real ${level.truePeak} dBTP` });
    const fps = plan.fps;
    const allowed = [
      ...resolved.timeline.clips.filter((clip) => clip.transition === "fade").map((clip): Span => [clip.from / fps - 0.1, (clip.from + clip.transitionFrames) / fps + 0.1]),
      ...(resolved.timeline.endCard ? [[resolved.timeline.endCard.from / fps - 0.1, resolved.duration + 1] as Span] : []),
    ];
    const black = (await blackStretches(run, final)).filter((at) => !allowed.some(([from, to]) => at >= from && at <= to));
    checks.push({ name: "sin cuadros negros", ok: black.length === 0, detail: black.length ? `en ${black.map(clock).join(", ")}` : "ninguno" });
    checks.push({ name: "arranca sin esperar", ok: indexFirst(final), detail: "el índice va antes del video" });
    const captions = resolved.timeline.captions;
    const endCard = resolved.timeline.endCard?.from ?? Infinity;
    const ordered = captions.every((caption, index) => caption.to > caption.from && caption.from >= (captions[index - 1]?.to ?? 0) - 1 && caption.to <= endCard);
    checks.push({ name: "subtítulos", ok: ordered, detail: plan.subtitles.enabled ? `${captions.length} bloques, en orden y fuera del cierre` : "sin subtítulos" });
    const changed: string[] = [];
    for (const source of edit.sources) {
      const asset = material.assets.find((candidate) => candidate.name === source.name && candidate.file.includes(source.id));
      if (!asset) continue;
      const original = source.kind === "attachment" ? this.deps.attachments.read(source.id)?.data : undefined;
      const hash = original ? createHash("sha256").update(original).digest("hex") : source.kind === "transfer" && this.transferPath(source.id) ? await hashFile(this.transferPath(source.id) as string) : asset.sha256;
      if (hash !== asset.sha256) changed.push(source.name);
    }
    checks.push({ name: "originales intactos", ok: changed.length === 0, detail: changed.length ? `cambiaron ${changed.join(", ")}` : "mismo contenido que al recibirlos" });
    return checks;
  }

  private async keep(version: EditVersion, plan: EditPlan, resolved: ResolvedEdit, material: Material, work: string, final: string, checks: EditResult["checks"], started: number, unresolved: string[]): Promise<EditResult> {
    const { attachments, run } = this.deps;
    const now = this.now();
    const slug = fileSlug(plan.title);
    const size = FORMATS[plan.format];
    const save = (path: string, name: string, mediaType: string) => attachments.save({ name, mediaType, data: readFileSync(path) }, now)?.id;
    const preview = join(work, "preview.mp4");
    await previewCopy(run, final, preview, size.height >= size.width);
    const cover = join(work, "cover.jpg");
    await frameAt(run, final, Math.min(resolved.duration / 3, 3), cover, 540);
    const previewId = save(preview, `${slug}-vista.mp4`, "video/mp4");
    const thumbnail = save(cover, `${slug}.jpg`, "image/jpeg");
    const srt = plan.subtitles.enabled ? save(join(work, "subtitles.srt"), `${slug}.srt`, "application/x-subrip") : undefined;
    rmSync(preview, { force: true });
    saveToTransfers(this.deps.transfers, { sender: "Editor de video", name: `${slug}.jpg`, mediaType: "image/jpeg", sourcePath: cover }, now);
    const warnings = [...new Set([...unresolved, ...resolved.warnings, ...material.assets.flatMap((asset) => asset.flags.filter((flag) => flag.startsWith("no se pudo")).map((flag) => `${asset.name}: ${flag}`))])];
    return {
      durationMs: Math.round(resolved.duration * 1000),
      file: final,
      size: statSync(final).size,
      ...(previewId ? { preview: previewId } : {}),
      ...(thumbnail ? { thumbnail } : {}),
      ...(srt ? { srt } : {}),
      notes: plan.notes,
      warnings,
      checks,
      renderSeconds: Math.round((Date.now() - started) / 1000),
    };
  }

  private notifyReady(editId: string, version: number, title: string, result: EditResult): void {
    const card = this.deps.store.card(editId, version);
    const text = `Listo «${title}» (${clock(result.durationMs / 1000)}). Miralo en la tarjeta; también quedó en Creaciones en calidad original.${result.warnings.length ? ` Ojo: ${result.warnings[0]}` : ""}`;
    this.notify(`edit:${editId}:${version}:ready`, text, "Tu video editado está listo.", card ? [card] : []);
  }

  private notifyFailed(editId: string, version: number, title: string, error: string): void {
    const card = this.deps.store.card(editId, version);
    this.notify(`edit:${editId}:${version}:failed`, `No pude terminar «${title}»: ${error}`, "No pude terminar un video.", card ? [card] : []);
  }

  private notify(key: string, text: string, body: string, cards: NonNullable<ReturnType<EditStore["card"]>>[]): void {
    const outbox = new Outbox(this.deps.db);
    const now = this.now();
    outbox.enqueue({ kind: "chat_message", dedupeKey: `${key}:chat`, payload: { text, cards } }, now);
    outbox.enqueue({ kind: "push", dedupeKey: `${key}:push`, payload: { title: NOTIFICATION_TITLE, category: "creations", body, tag: key, url: "/" } }, now);
  }
}
