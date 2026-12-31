import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { layerSource, STUDIO_FPS, STUDIO_SIZES, type Scene, type StudioPlan } from "@jarvis/contracts";
import { captionGroups, captionLane, captionLimits, groupsToSrt, type SceneAsset, type SceneWord } from "@jarvis/video/studio";
import type { AttachmentStore } from "../attachments/attachment-store.js";
import type { Db } from "../db/database.js";
import { NOTIFICATION_TITLE } from "../push/notification.js";
import { saveToTransfers, type TransferSink } from "../transfers/transfer-output.js";
import { formatDuration } from "../videos/video-paths.js";
import { lightVersion, thumbnail, type Exec } from "../videos/video-qa.js";
import { serveFolder } from "../videos/video-render.js";
import { Outbox } from "../worker/outbox.js";
import { CaptureError, outlineOf, recordCaptures } from "./capture.js";
import { extractFrames, feedbackFor, reviewWithRetry } from "./review.js";
import { allowedAttachments, frameCount, frameMs, normalizePlan, planIssues, totalMs, sceneKey } from "./plan.js";
import { PlanFailure, planVideo, resolveStyle, type PlannerAttachment, type PlannerDeps } from "./planner.js";
import { fetchWebImages, imageQueries, type WebImage } from "./web-images.js";
import { readOvanteBrand } from "./ovante-brand.js";
import { anchorToWords } from "./anchors.js";
import { DIRECT_EDIT } from "./edits.js";
import { defaultQuery, snapToBeats, type MusicBed, type MusicLibrary } from "./music.js";
import { readWavMono, speechGain, synthSfx, writeMix, type MixTrack } from "./sound.js";
import { assemble, checkStudioFile, masterMix, RENDER_ENGINE, renderScenes, sameStart, segmentPath, type QaCheck, type SceneRender } from "./studio-render.js";
import { EXTERNAL_SOURCE, STUDIO_STAGE_STARTS, type StudioFiles, type StudioSceneState, type StudioStore, type StudioUsage, type StudioVersion } from "./studio-store.js";
import type { StudioVoices, StudioNarration } from "./voice.js";
import { SpeechUnavailableError } from "../voice/types.js";

export const STUDIO_LEASE_MS = 10 * 60_000;
const RENDER_TIMEOUT_MS = 90 * 60_000;
const ELEVENLABS_USD_PER_CHARACTER = 0.00008;
const CAPTURE_ENGINE = "capture-1";
const CAPTURE_RETRIES = 2;
const REVIEW_ROUNDS = 2;

/** A failure the owner fixes by changing the request; a retry would end the same way. */
export class StudioError extends Error {}

export interface StudioPipelineDeps {
  db: Db;
  store: StudioStore;
  attachments: AttachmentStore;
  transfers?: TransferSink;
  /** Without a model, versions that need a plan fail with a clear reason. */
  planner?: PlannerDeps & { providerName?: string };
  voices: StudioVoices;
  /** Real tracks for the music; without it the music is the bed made of code. */
  music?: MusicLibrary;
  exec: Exec;
  bundleDir: string;
  studioDir: string;
  concurrency?: number;
  log: { info(data: object, message: string): void; warn(data: object, message: string): void };
  render?: typeof renderScenes;
  capture?: typeof recordCaptures;
  outline?: typeof outlineOf;
  now?: () => Date;
}

function slug(title: string): string {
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

function kindOf(mediaType: string): PlannerAttachment["kind"] {
  return mediaType.startsWith("image/") ? "image" : mediaType.startsWith("video/") ? "video" : mediaType.startsWith("audio/") ? "audio" : "other";
}

interface SceneAudio {
  narration?: StudioNarration;
  words: SceneWord[];
}

interface Built {
  plan: StudioPlan;
  audio: SceneAudio[];
  scenes: SceneRender[];
  states: StudioSceneState[];
  mix: { path: string } | undefined;
  final: string;
  size: { width: number; height: number };
  durationMs: number;
  segmentsDir: string;
  notes: string[];
}

/** Effects only mark the edit: well under the voice and the music, whatever gain the plan asks for. */
const SFX_LEVEL = 0.42;
const TAIL_MS = 450;

/**
 * When the whole script came out of one take, the voice leads the edit: each narrated scene starts
 * where its stretch of the take starts (in the silence before its first word) and lasts until the
 * next scene's stretch begins, so the story runs on with no dead air and no word is ever cut. A scene
 * with no narration, or the last one before it, keeps its plan.
 */
export function takeTiming(scenes: Scene[], takes: StudioNarration[], spoken: number[]): Map<number, { durationMs: number; delayMs: number }> {
  const timing = new Map<number, { durationMs: number; delayMs: number }>();
  if (takes.length === 0 || takes.some((take) => take.takeStartMs === undefined || take.words.length === 0)) return timing;
  for (const [position, index] of spoken.entries()) {
    const take = takes[position]!;
    const next = takes[position + 1];
    const continues = next !== undefined && spoken[position + 1] === index + 1;
    const start = frameMs(take.takeStartMs!);
    const natural = continues ? frameMs(next.takeStartMs!) - start : Math.max(frameMs(take.words[take.words.length - 1]!.toMs + TAIL_MS), scenes[index]!.durationMs);
    timing.set(index, { durationMs: Math.max(500, natural), delayMs: Math.max(0, Math.round(take.takeStartMs! - start)) });
  }
  return timing;
}

interface SavedVoice {
  text: string;
  engine: string;
  voiceId: string | null;
  durationMs: number;
  characters: number;
  words: StudioNarration["words"];
}

const REVIEW_CHECK = "revisión visual";

interface Reviewed {
  built: Built;
  notes: string[];
  check?: QaCheck;
}

/** The spoken scenes whose captions have no clear band and end up over another element. */
function coveringCaptions(plan: StudioPlan, audio: SceneAudio[]): string[] {
  const { width, height } = STUDIO_SIZES[plan.format];
  return plan.scenes
    .filter((scene, index) => {
      const words = audio[index]!.words;
      if (scene.captions === false || words.length === 0) return false;
      return captionLane(scene, width, height, plan.captions.position, { fromMs: words[0]!.fromMs, toMs: words[words.length - 1]!.toMs }).plate;
    })
    .map((scene) => scene.name);
}

/** Turns a queued version into a finished, verified MP4: plan, voice, scenes, sound, assembly and checks. */
export class StudioPipeline {
  private readonly now: () => Date;

  constructor(private readonly deps: StudioPipelineDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  async run(version: StudioVersion): Promise<void> {
    const { studioId } = version;
    const started = Date.now();
    const dir = join(this.deps.studioDir, studioId);
    const vdir = join(dir, `v${version.version}`);
    mkdirSync(vdir, { recursive: true, mode: 0o700 });
    const usage: StudioUsage = { engine: RENDER_ENGINE, costUsd: 0 };
    try {
      let plan = version.plan;
      if (!plan) {
        const planned = await this.plan(version, usage);
        plan = planned;
      }
      if (version.review) {
        if (this.deps.store.hold(studioId, version.version, this.now())) this.notifyDraft(version, plan);
        return;
      }
      let result: Awaited<ReturnType<StudioPipeline["produce"]>> | undefined;
      for (let attempt = 0; !result; attempt += 1) {
        try {
          result = await this.produce(version, plan, dir, vdir, usage, started);
        } catch (error) {
          if (!(error instanceof CaptureError)) throw error;
          if (attempt >= CAPTURE_RETRIES || !this.deps.planner) throw new StudioError(`No pude grabar la aplicación: ${error.message}`);
          plan = await this.plan(version, usage, { plan, instruction: `La grabación de la aplicación falló: ${error.message}. Corregí los pasos de esa captura (los textos tienen que ser exactamente los que se ven en pantalla) o usá otra forma de mostrarla.` });
        }
      }
      if (this.deps.store.finish(studioId, version.version, result, this.now())) this.notifyReady(version, result.durationMs, result.qa.passed ? [] : result.qa.checks.filter((check) => !check.ok).map((check) => `${check.name}: ${check.detail}`));
      this.deps.log.info({ studioId, version: version.version, ...result.usage }, "studio ready");
    } catch (error) {
      const message = error instanceof Error ? error.message : "error desconocido";
      if (message === "cancelled") return;
      const status = this.deps.store.fail(studioId, version.version, message, !(error instanceof StudioError), this.now());
      this.deps.log.warn({ studioId, version: version.version, status, err: message.slice(0, 200) }, "studio failed");
      if (status === "failed") this.notifyFailed(version, message);
    }
  }

  private advance(version: StudioVersion, status: "planning" | "voice" | "render" | "mix" | "verify", stage: string, progress: number): boolean {
    return this.deps.store.stage(version.studioId, version.version, status, stage, progress, this.now(), STUDIO_LEASE_MS);
  }

  private readonly found = new Map<string, WebImage[]>();

  /** The pictures the request needs from the web, looked up once per version. */
  private async webImages(version: StudioVersion): Promise<WebImage[]> {
    const key = `${version.studioId}:${version.version}`;
    const kept = this.found.get(key);
    if (kept) return kept;
    const planner = this.deps.planner;
    if (!planner) return [];
    if (this.found.size > 50) this.found.clear();
    const controller = new AbortController();
    const queries = await imageQueries(planner.complete, version.request.request, controller.signal, planner.model);
    const images = queries.length > 0 ? await fetchWebImages(queries, this.deps.attachments, this.now()) : [];
    this.found.set(key, images);
    return images;
  }

  private async plan(version: StudioVersion, usage: StudioUsage, feedback?: { plan: StudioPlan; instruction: string }): Promise<StudioPlan> {
    const planner = this.deps.planner;
    if (!planner) throw new StudioError("El estudio no tiene un modelo configurado para escribir el guion.");
    const store = this.deps.store;
    const brand = store.get(version.studioId)?.ownerName === EXTERNAL_SOURCE ? readOvanteBrand(this.deps.studioDir, this.deps.attachments) : store.brand();
    const parent = version.parentVersion ? store.version(version.studioId, version.parentVersion) : undefined;
    const attachments = version.request.attachmentIds.flatMap((id) => {
      const found = this.deps.attachments.get(id);
      return found ? [{ id, name: found.name, kind: kindOf(found.mediaType) }] : [];
    });
    const allowed = allowedAttachments(version.request, brand, feedback?.plan ?? parent?.plan);
    const web = await this.webImages(version);
    for (const image of web) {
      allowed.add(image.id);
      attachments.push({ id: image.id, name: `${image.name} (imagen de internet para «${image.query}»)`, kind: "image" });
    }
    const controller = new AbortController();
    const watch = setInterval(() => {
      if (!store.isWorking(version.studioId, version.version)) controller.abort();
    }, 2000);
    const started = Date.now();
    try {
      const apps = version.request.apps ?? [];
      const outlines: Record<string, string> = {};
      for (const app of apps) {
        const outline = await (this.deps.outline ?? outlineOf)(app.url, { allowedUrls: apps.map((item) => item.url) });
        if (outline) outlines[app.url] = outline;
      }
      const { plan } = await planVideo(planner, {
        outlines,
        request: version.request,
        ...(brand ? { brand } : {}),
        attachments,
        ...(feedback ? { previous: { plan: feedback.plan, instruction: feedback.instruction, keep: [] } } : parent?.plan && version.instruction ? { previous: { plan: parent.plan, instruction: version.instruction, keep: version.keep ?? [] } } : {}),
        signal: controller.signal,
        has: (id) => allowed.has(id) && Boolean(this.deps.attachments.get(id)),
      });
      const styled = resolveStyle(plan, brand, version.request.useBrand);
      for (const image of web) if (styled.scenes.some((scene) => scene.layers.some((layer) => layerSource(layer) === image.id))) styled.notes = [...styled.notes, `Imagen de internet: ${image.credit}`].slice(0, 8);
      store.savePlan(version.studioId, version.version, styled, styled.notes, this.now());
      usage.planMs = Date.now() - started;
      usage.provider = planner.providerName ?? "claude";
      if (planner.model) usage.model = planner.model;
      return styled;
    } catch (error) {
      if (controller.signal.aborted) throw new Error("cancelled", { cause: error });
      throw error instanceof PlanFailure ? new StudioError(error.message) : error;
    } finally {
      clearInterval(watch);
    }
  }

  private async produce(version: StudioVersion, initial: StudioPlan, dir: string, vdir: string, usage: StudioUsage, started: number): Promise<{ files: StudioFiles; qa: { passed: boolean; checks: QaCheck[] }; usage: StudioUsage; durationMs: number }> {
    const { store } = this.deps;
    const { studioId } = version;
    let built = await this.build(version, initial, dir, vdir, usage);
    const reviews: Reviewed = this.editParent(version) ? { built, notes: ["Edición directa: solo se volvió a dibujar lo que cambió y no se pasó por la revisión automática."] } : await this.reviewLoop(version, built, dir, vdir, usage);
    built = reviews.built;
    this.keepVoices(dirname(built.final), vdir);
    const { plan, audio, states, mix, final, size, durationMs } = built;
    if (reviews.notes.length > 0) {
      built.notes.push(...reviews.notes);
      store.savePlan(studioId, version.version, plan, built.notes, this.now());
    }
    const verifyStart = Date.now();
    const checks = await checkStudioFile({ exec: this.deps.exec, file: final, width: size.width, height: size.height, fps: STUDIO_FPS, durationMs, expectAudio: Boolean(mix) });
    checks.push(...this.planChecks(plan, audio, version.request));
    if (reviews.check) checks.push(reviews.check);
    const same = await this.startCheck(version, states, final, vdir);
    if (same) checks.push(same);
    const light = join(vdir, "light.mp4");
    await lightVersion(this.deps.exec, final, light, plan.format === "vertical");
    const cover = join(vdir, "thumbnail.jpg");
    await thumbnail(this.deps.exec, final, cover, this.coverAt(plan));
    const groups = plan.scenes.flatMap((scene, index) => captionGroups(audio[index]!.words.map((word) => ({ ...word, fromMs: word.fromMs + this.startOf(plan, index), toMs: word.toMs + this.startOf(plan, index) })), captionLimits(plan.format === "vertical")));
    const srt = join(vdir, "subtitles.srt");
    writeFileSync(srt, groupsToSrt(groups));
    usage.verifyMs = Date.now() - verifyStart;
    usage.totalMs = Date.now() - started;

    const files = this.saveFiles(version, plan, final, light, cover, plan.captions.enabled && groups.length > 0 ? srt : undefined);
    usage.bytes = files.size ?? statSync(final).size;
    rmSync(light, { force: true });
    rmSync(join(vdir, "concat.txt"), { force: true });
    return { files, qa: { passed: checks.every((check) => check.ok), checks }, usage, durationMs: Math.round(durationMs) };
  }

  private async build(version: StudioVersion, initial: StudioPlan, dir: string, vdir: string, usage: StudioUsage): Promise<Built> {
    const { store } = this.deps;
    const { studioId } = version;
    const parentPlanIssues = planIssues(initial, { has: (id) => Boolean(this.deps.attachments.get(id)) }, version.request);
    if (parentPlanIssues.errors.length > 0) throw new StudioError(`El plan no se puede renderizar: ${parentPlanIssues.errors.slice(0, 3).join(" ")}`);
    const notes = [...initial.notes];

    if (!this.advance(version, "voice", "Grabando la voz", STUDIO_STAGE_STARTS.voice)) throw new Error("cancelled");
    const voiceStart = Date.now();
    const voiced = await this.voice(version, normalizePlan(initial), vdir, usage, notes);
    usage.voiceMs = Date.now() - voiceStart;
    const { audio } = voiced;
    const anchored = { ...normalizePlan(voiced.plan), scenes: normalizePlan(voiced.plan).scenes.map((scene, index) => anchorToWords(scene, audio[index]!.words)) };
    const { plan, bed } = await this.music(version, anchored, audio, notes);
    store.savePlan(studioId, version.version, plan, notes, this.now());

    const captured = await this.captures(version, plan, dir);
    const assets = this.assets(plan, dir, captured);
    const size = STUDIO_SIZES[plan.format];
    const scenes: SceneRender[] = plan.scenes.map((scene, index) => {
      const words = audio[index]!.words;
      const key = sceneKey(scene, { plan, words, assetDigests: assets.digests, engine: RENDER_ENGINE });
      return {
        key,
        props: {
          scene,
          style: plan.style,
          width: size.width,
          height: size.height,
          fps: STUDIO_FPS,
          durationInFrames: frameCount(scene.durationMs),
          words,
          captions: plan.captions,
          assetBase: "",
          assets: assets.map,
        },
      };
    });
    const segmentsDir = join(dir, "segments");
    const states: StudioSceneState[] = plan.scenes.map((scene, index) => ({ id: scene.id, name: scene.name, durationMs: scene.durationMs, key: scenes[index]!.key, reused: existsSync(segmentPath(segmentsDir, scenes[index]!.key)) }));
    store.saveScenes(studioId, version.version, states, totalMs(plan), this.now());

    const total = scenes.reduce((sum, scene) => sum + scene.props.durationInFrames, 0);
    const doneFrames = new Array<number>(scenes.length).fill(0);
    scenes.forEach((scene, index) => {
      if (states[index]!.reused) doneFrames[index] = scene.props.durationInFrames;
    });
    if (!this.advance(version, "render", "Animando las escenas", STUDIO_STAGE_STARTS.render)) throw new Error("cancelled");
    const renderStart = Date.now();
    const server = await serveFolder(join(dir, "assets"));
    try {
      const withBase = scenes.map((scene) => ({ ...scene, props: { ...scene.props, assetBase: server.url } }));
      const counts = await (this.deps.render ?? renderScenes)({
        bundleDir: this.deps.bundleDir,
        segmentsDir,
        scenes: withBase,
        concurrency: this.deps.concurrency ?? 1,
        timeoutMs: RENDER_TIMEOUT_MS,
        onScene: (index, state, ms) => {
          if (state === "done") {
            doneFrames[index] = scenes[index]!.props.durationInFrames;
            if (ms !== undefined) states[index]!.renderMs = ms;
            store.saveScenes(studioId, version.version, states, totalMs(plan), this.now());
          }
          const name = plan.scenes[index]!.name;
          this.advance(version, "render", state === "start" ? `Animando «${name}» (${index + 1} de ${scenes.length})` : "Animando las escenas", STUDIO_STAGE_STARTS.render + (doneFrames.reduce((a, b) => a + b, 0) / total) * (STUDIO_STAGE_STARTS.mix - STUDIO_STAGE_STARTS.render));
        },
        onProgress: (index, progress) => {
          const frames = doneFrames.reduce((a, b) => a + b, 0) + progress * scenes[index]!.props.durationInFrames;
          this.advance(version, "render", `Animando «${plan.scenes[index]!.name}» (${index + 1} de ${scenes.length})`, STUDIO_STAGE_STARTS.render + (frames / total) * (STUDIO_STAGE_STARTS.mix - STUDIO_STAGE_STARTS.render));
        },
        shouldStop: () => !store.isWorking(studioId, version.version),
      });
      usage.scenesRendered = counts.rendered;
      usage.scenesReused = counts.reused;
    } finally {
      await server.close();
    }
    usage.renderMs = Date.now() - renderStart;

    if (!this.advance(version, "mix", "Mezclando el sonido", STUDIO_STAGE_STARTS.mix)) throw new Error("cancelled");
    const mixStart = Date.now();
    const mix = this.mix(plan, audio, vdir, bed);
    if (mix) await masterMix(this.deps.exec, mix.path);
    usage.mixMs = Date.now() - mixStart;

    if (!this.advance(version, "verify", "Armando el MP4 y revisándolo", STUDIO_STAGE_STARTS.verify)) throw new Error("cancelled");
    const durationMs = scenes.reduce((sum, scene) => sum + (scene.props.durationInFrames / STUDIO_FPS) * 1000, 0);
    const final = join(vdir, "final.mp4");
    await assemble(this.deps.exec, scenes.map((scene) => segmentPath(segmentsDir, scene.key)), mix?.path, final, vdir);
    return { plan, audio, scenes, states, mix, final, size, durationMs, segmentsDir, notes };
  }

  /** The version a direct edit comes from: its voice, scenes and recordings are reused as they were. */
  private editParent(version: StudioVersion): StudioVersion | undefined {
    if (!version.instruction?.startsWith(DIRECT_EDIT) || !version.parentVersion) return undefined;
    return this.deps.store.version(version.studioId, version.parentVersion);
  }

  private savedVoice(parentDir: string, sceneId: string): { meta: SavedVoice; path: string } | undefined {
    const base = join(parentDir, `voice-${sceneId}`);
    if (!existsSync(`${base}.json`) || !existsSync(`${base}.wav`)) return undefined;
    try {
      return { meta: JSON.parse(readFileSync(`${base}.json`, "utf8")) as SavedVoice, path: `${base}.wav` };
    } catch {
      return undefined;
    }
  }

  /** The voice files of the delivered build live next to the video: a fix round that was delivered brings its own up. */
  private keepVoices(delivered: string, vdir: string): void {
    if (delivered === vdir) return;
    for (const file of readdirSync(delivered)) if (/^voice-[a-z0-9-]+\.(wav|json)$/.test(file)) copyFileSync(join(delivered, file), join(vdir, file));
  }

  private startOf(plan: StudioPlan, index: number): number {
    return plan.scenes.slice(0, index).reduce((sum, scene) => sum + scene.durationMs, 0);
  }

  private coverAt(plan: StudioPlan): number {
    const best = plan.scenes.findLast((scene) => scene.layers.some((layer) => layer.type === "text")) ?? plan.scenes[0]!;
    const index = plan.scenes.indexOf(best);
    return Math.max(0, this.startOf(plan, index) + best.durationMs - 400);
  }

  /** Records the narration of every scene, lengthening a scene when its voice would be cut. */
  private async voice(version: StudioVersion, plan: StudioPlan, vdir: string, usage: StudioUsage, notes: string[]): Promise<{ plan: StudioPlan; audio: SceneAudio[] }> {
    const wanted = plan.audio.voice !== "none" && plan.scenes.some((scene) => scene.narration);
    const audio: SceneAudio[] = plan.scenes.map(() => ({ words: [] }));
    if (!wanted) return { plan, audio };
    const engine = this.deps.voices.choose(plan.audio.voice, version.request.voiceId);
    if (!engine) {
      notes.push("No hay una voz configurada en el servidor: el video salió sin narración.");
      return { plan: { ...plan, audio: { ...plan.audio, voice: "none" } }, audio };
    }
    const spoken = plan.scenes.flatMap((scene, index) => (scene.narration ? [index] : []));
    const parent = this.editParent(version);
    const parentDir = parent ? join(vdir, "..", `v${parent.version}`) : undefined;
    const kept = new Map<number, { meta: SavedVoice; path: string }>();
    if (parentDir) {
      for (const index of spoken) {
        const scene = plan.scenes[index]!;
        const found = this.savedVoice(parentDir, scene.id);
        if (found && found.meta.text === scene.narration!.text && found.meta.engine === engine.id && found.meta.voiceId === (version.request.voiceId ?? null)) kept.set(index, found);
      }
    }
    let takes: StudioNarration[];
    const aloneNote: string[] = [];
    if (kept.size > 0) {
      takes = [];
      for (const index of spoken) {
        const saved = kept.get(index);
        if (saved) {
          takes.push({ path: saved.path, durationMs: saved.meta.durationMs, words: saved.meta.words, characters: saved.meta.characters, cached: true, engine: engine.id });
          continue;
        }
        try {
          takes.push(await engine.narrate(plan.scenes[index]!.narration!.text));
          aloneNote.push(plan.scenes[index]!.name);
        } catch (failure) {
          if (failure instanceof SpeechUnavailableError) throw new StudioError(failure.message);
          throw new StudioError(failure instanceof Error ? failure.message : "No pude grabar la voz.");
        }
      }
    } else {
      try {
        takes = await engine.narrateScript(spoken.map((index) => plan.scenes[index]!.narration!.text));
      } catch (error) {
        if (error instanceof SpeechUnavailableError) throw new StudioError(error.message);
        takes = [];
        for (const index of spoken) {
          try {
            takes.push(await engine.narrate(plan.scenes[index]!.narration!.text));
          } catch (failure) {
            throw new StudioError(failure instanceof Error ? failure.message : "No pude grabar la voz.");
          }
        }
      }
    }
    if (!this.advance(version, "voice", "Grabando la voz", STUDIO_STAGE_STARTS.render)) throw new Error("cancelled");
    const timed = kept.size > 0 ? new Map<number, { durationMs: number; delayMs: number }>() : takeTiming(plan.scenes, takes, spoken);
    const scenes: Scene[] = [];
    let characters = 0;
    let cached = 0;
    for (const [index, scene] of plan.scenes.entries()) {
      const narration = takes[spoken.indexOf(index)];
      if (!scene.narration || !narration) {
        scenes.push(scene);
        continue;
      }
      const reused = kept.has(index);
      if (!reused) characters += narration.characters;
      if (narration.cached && !reused) cached += narration.characters;
      usage.voiceEngine = engine.id;
      if (!reused && engine.id.startsWith("elevenlabs")) usage.costUsd += (narration.cached ? 0 : narration.characters) * ELEVENLABS_USD_PER_CHARACTER;
      const led = timed.get(index);
      const delay = led?.delayMs ?? scene.narration.delayMs;
      const need = delay + narration.durationMs + 500;
      let durationMs = led?.durationMs ?? scene.durationMs;
      if (kept.size > 0 && !reused) durationMs = Math.max(scene.durationMs, frameMs(delay + narration.durationMs + 450));
      else if (!led && !reused && need > durationMs) {
        durationMs = frameMs(need);
        notes.push(`La escena «${scene.name}» se alargó a ${(durationMs / 1000).toFixed(1)} s para que entre la narración.`);
      }
      audio[index] = { narration, words: narration.words.map((word) => ({ text: word.text, fromMs: word.fromMs + delay, toMs: word.toMs + delay })) };
      scenes.push({ ...scene, durationMs, narration: { ...scene.narration, delayMs: delay } });
      copyFileSync(narration.path, join(vdir, `voice-${index}.wav`));
      copyFileSync(narration.path, join(vdir, `voice-${scene.id}.wav`));
      const saved: SavedVoice = { text: scene.narration.text, engine: engine.id, voiceId: version.request.voiceId ?? null, durationMs: narration.durationMs, characters: narration.characters, words: narration.words };
      writeFileSync(join(vdir, `voice-${scene.id}.json`), JSON.stringify(saved), { mode: 0o600 });
    }
    if (timed.size > 0) notes.push("Los cortes de escena siguen a la voz: el relato corre sin pausas entre una escena y otra.");
    if (aloneNote.length > 0) notes.push(`La voz de ${aloneNote.map((name) => `«${name}»`).join(", ")} se grabó aparte; el resto de la voz quedó como estaba.`);
    usage.ttsCharacters = characters;
    usage.ttsCachedCharacters = cached;
    return { plan: { ...plan, scenes }, audio };
  }

  /** Records the plan's applications, or reuses the recordings an earlier version of the same spec made. */
  private async captures(version: StudioVersion, plan: StudioPlan, dir: string): Promise<Record<string, { path: string; digest: string }>> {
    if (plan.captures.length === 0) return {};
    const folder = join(dir, "captures");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const days = this.editParent(version) ? [...new Set([this.now().toISOString().slice(0, 10), ...this.deps.store.versions(version.studioId).map((item) => item.createdAt.slice(0, 10))])] : [this.now().toISOString().slice(0, 10)];
    const entries = plan.captures.map((capture) => {
      const digestOf = (day: string) => createHash("sha256").update(JSON.stringify({ capture, engine: CAPTURE_ENGINE, day: "url" in capture.source ? day : "" })).digest("hex").slice(0, 16);
      const digest = days.map(digestOf).find((candidate) => existsSync(join(folder, `${candidate}.mp4`))) ?? digestOf(days[0]!);
      return { capture, digest, path: join(folder, `${digest}.mp4`) };
    });
    if (entries.some((entry) => !existsSync(entry.path))) {
      if (!this.advance(version, "render", "Grabando las aplicaciones funcionando", STUDIO_STAGE_STARTS.render)) throw new Error("cancelled");
      const work = join(folder, `work-${Date.now()}`);
      try {
        const recorded = await (this.deps.capture ?? recordCaptures)(plan.captures, { exec: this.deps.exec, dir: work, allowedUrls: (version.request.apps ?? []).map((app) => app.url) });
        for (const entry of entries) renameSync(recorded[entry.capture.id]!, entry.path);
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    }
    return Object.fromEntries(entries.map((entry) => [`capture:${entry.capture.id}`, { path: entry.path, digest: entry.digest }]));
  }

  /** Copies the owner's files, the logo and the recordings next to the renders so the browser can load them. */
  private assets(plan: StudioPlan, dir: string, captured: Record<string, { path: string; digest: string }>): { map: Record<string, SceneAsset>; digests: Record<string, string> } {
    const folder = join(dir, "assets");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const map: Record<string, SceneAsset> = {};
    const digests: Record<string, string> = {};
    const ids = new Set<string>();
    for (const scene of plan.scenes) for (const layer of scene.layers) {
      const source = layerSource(layer);
      if (!source) continue;
      if (source.startsWith("capture:")) {
        const recording = captured[source];
        if (!recording) throw new StudioError(`Una capa muestra «${source}» y esa captura no existe en el plan.`);
        const file = `${source.replace(":", "-")}-${recording.digest}.mp4`;
        copyFileSync(recording.path, join(folder, file));
        map[source] = { file, kind: "video" };
        digests[source] = recording.digest;
      } else ids.add(source);
    }
    for (const id of ids) {
      const stored = this.deps.attachments.read(id);
      const kind = stored?.attachment.mediaType.startsWith("image/") ? "image" : stored?.attachment.mediaType.startsWith("video/") ? "video" : undefined;
      if (!stored || !kind) throw new StudioError("Una capa usa un archivo que no existe o que no es una foto ni un video.");
      const extension = stored.attachment.name.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || (kind === "image" ? "jpg" : "mp4");
      const file = `${id}.${extension}`;
      writeFileSync(join(folder, file), stored.data, { mode: 0o600 });
      map[id] = { file, kind };
      digests[id] = createHash("sha256").update(stored.data).digest("hex").slice(0, 16);
    }
    return { map, digests };
  }

  /** Looks at frames of the finished video and, when something is wrong, has the planner fix it and renders again (at most twice; a review that cannot run never blocks the video). */
  private async reviewLoop(version: StudioVersion, first: Built, dir: string, vdir: string, usage: StudioUsage): Promise<Reviewed> {
    const planner = this.deps.planner;
    const notes: string[] = [];
    let built = first;
    let check: QaCheck | undefined;
    if (!planner || process.env.STUDIO_REVIEW === "off") return { built, notes };
    for (let round = 1; round <= REVIEW_ROUNDS; round += 1) {
      if (!this.advance(version, "verify", `Revisando el video cuadro por cuadro (${round} de ${REVIEW_ROUNDS})`, STUDIO_STAGE_STARTS.verify)) throw new Error("cancelled");
      const controller = new AbortController();
      let verdict: Awaited<ReturnType<typeof reviewWithRetry>>;
      try {
        const frames = await extractFrames(this.deps.exec, built.final, vdir, built.plan);
        verdict = await reviewWithRetry(planner, { frames, plan: built.plan, signal: controller.signal });
      } catch (error) {
        this.deps.log.warn({ studioId: version.studioId, err: error instanceof Error ? error.message.slice(0, 200) : "review" }, "studio review skipped");
        check = { name: REVIEW_CHECK, ok: false, detail: "no se pudo hacer: hay que mirarlo a mano" };
        notes.push("La revisión visual automática no se pudo hacer esta vez.");
        break;
      }
      if (verdict.ok) {
        check = { name: REVIEW_CHECK, ok: true, detail: "sin problemas a la vista" };
        notes.push(round === 1 ? "Revisión visual automática: sin problemas." : `Revisión visual automática: corregido en ${round - 1} vuelta(s) y sin problemas.`);
        break;
      }
      check = { name: REVIEW_CHECK, ok: false, detail: verdict.issues.map((issue) => issue.problem).slice(0, 3).join("; ") };
      if (round === REVIEW_ROUNDS) {
        notes.push(`Revisión visual: quedaron observaciones sin resolver: ${verdict.issues.map((issue) => issue.problem).slice(0, 3).join("; ")}.`);
        break;
      }
      const before = built;
      try {
        const fixed = await this.plan(version, usage, { plan: before.plan, instruction: feedbackFor(verdict) });
        const folder = join(vdir, `fix-${round}`);
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        built = await this.build(version, fixed, dir, folder, usage);
      } catch (error) {
        if (error instanceof Error && error.message === "cancelled") throw error;
        this.deps.log.warn({ studioId: version.studioId, err: error instanceof Error ? error.message.slice(0, 200) : "fix" }, "studio review fix failed");
        notes.push("La revisión visual encontró observaciones, pero no se pudieron corregir sola: se entregó la versión anterior.");
        built = before;
        this.deps.store.savePlan(version.studioId, version.version, before.plan, before.notes, this.now());
        this.deps.store.saveScenes(version.studioId, version.version, before.states, totalMs(before.plan), this.now());
        break;
      }
    }
    return { built, notes, ...(check ? { check } : {}) };
  }

  /** Finds the real track for the music and moves the cuts and effects onto its beats; without one the bed made of code plays. */
  private async music(version: StudioVersion, plan: StudioPlan, audio: SceneAudio[], notes: string[]): Promise<{ plan: StudioPlan; bed?: MusicBed }> {
    const { music } = plan.audio;
    if (music.kind === "none" || !this.deps.music) return { plan };
    if (!this.advance(version, "voice", "Buscando la música", STUDIO_STAGE_STARTS.render)) throw new Error("cancelled");
    let bed: MusicBed | undefined;
    try {
      bed = await this.deps.music.prepare({ query: music.query ?? defaultQuery(music.kind, music.bpm), free: music.free, durationMs: totalMs(plan) + 2000, plannedBpm: music.bpm });
    } catch (error) {
      this.deps.log.warn({ studioId: version.studioId, err: error instanceof Error ? error.message.slice(0, 200) : "music" }, "studio music not found");
    }
    if (!bed) {
      notes.push("No pude conseguir una pista de música real: usé la música generada por código.");
      return { plan };
    }
    const needs = plan.scenes.map((scene, index) => {
      const spoken = audio[index]?.narration;
      return spoken && scene.narration ? scene.narration.delayMs + spoken.durationMs + 350 : 0;
    });
    notes.push(`Música: «${bed.title}» (de YouTube; revisá su licencia o atribución si hace falta), a ${Math.round(bed.bpm)} pulsos por minuto; los cortes y los efectos caen en sus golpes.`);
    const edit = this.editParent(version);
    const same = edit?.plan && JSON.stringify({ ...edit.plan.audio.music, level: 0 }) === JSON.stringify({ ...plan.audio.music, level: 0 });
    return { plan: same ? plan : snapToBeats(plan, bed.beatMs, needs), bed };
  }

  private mix(plan: StudioPlan, audio: SceneAudio[], vdir: string, bed?: MusicBed): { path: string } | undefined {
    const tracks: MixTrack[] = [];
    const narration: { startMs: number; endMs: number }[] = [];
    let cursor = 0;
    for (const [index, scene] of plan.scenes.entries()) {
      const spoken = audio[index]!.narration;
      if (spoken && scene.narration) {
        const data = readWavMono(spoken.path);
        const startMs = cursor + scene.narration.delayMs;
        tracks.push({ startMs, data, gain: speechGain(data), pan: 0 });
        narration.push({ startMs, endMs: startMs + spoken.durationMs });
      }
      if (plan.audio.sfx) for (const [cueIndex, cue] of scene.cues.entries()) tracks.push({ startMs: cursor + cue.atMs, data: synthSfx(cue.kind, index * 31 + cueIndex + 1), gain: cue.gain * SFX_LEVEL, pan: cue.pan });
      cursor += scene.durationMs;
    }
    const music = plan.audio.music.kind === "none" ? undefined : { kind: plan.audio.music.kind, bpm: plan.audio.music.bpm, level: plan.audio.music.level, ...(bed ? { bed: bed.data } : {}) };
    if (tracks.length === 0 && !music) return undefined;
    const path = join(vdir, "mix.wav");
    writeMix({ durationMs: totalMs(plan), narration, tracks, ...(music ? { music } : {}) }, path);
    return { path };
  }

  private planChecks(plan: StudioPlan, audio: SceneAudio[], request: StudioVersion["request"]): QaCheck[] {
    const checks: QaCheck[] = [];
    const issues = planIssues(plan, undefined, request);
    checks.push({ name: "legibilidad en celular", ok: issues.errors.length === 0 && !issues.warnings.some((warning) => /contraste|borde/.test(warning)), detail: issues.errors.concat(issues.warnings.filter((warning) => /contraste|borde/.test(warning))).join(" ") || "textos de 3.2 o más, con contraste y dentro del cuadro" });
    if (plan.captions.enabled) {
      const covered = coveringCaptions(plan, audio);
      checks.push({ name: "subtítulos sin tapar nada", ok: covered.length === 0, detail: covered.length ? `no queda una franja libre en: ${covered.join(", ")}` : "todas las escenas habladas tienen una franja libre" });
    }
    const spoken = plan.scenes.flatMap((scene, index) => (audio[index]!.narration ? [{ scene, words: audio[index]!.words }] : []));
    if (spoken.length > 0) {
      const ordered = spoken.every(({ scene, words }) => words.every((word, i) => word.toMs > word.fromMs && word.fromMs >= (words[i - 1]?.fromMs ?? 0) && word.toMs <= scene.durationMs + 1));
      checks.push({ name: "voz y subtítulos sincronizados", ok: ordered, detail: `${spoken.reduce((sum, item) => sum + item.words.length, 0)} palabras con tiempos dentro de su escena (medidos por la voz)` });
    }
    return checks;
  }

  /** For a revision: the stretch of unchanged scenes at the start must show the same pictures as the version it came from. */
  private async startCheck(version: StudioVersion, states: StudioSceneState[], final: string, vdir: string): Promise<QaCheck | undefined> {
    if (!version.parentVersion) return undefined;
    const parent = this.deps.store.version(version.studioId, version.parentVersion);
    const before = join(vdir, "..", `v${version.parentVersion}`, "final.mp4");
    if (!parent || !existsSync(before) || parent.scenes.length === 0) return undefined;
    let same = 0;
    while (same < states.length && same < parent.scenes.length && states[same]!.key === parent.scenes[same]!.key) same++;
    if (same === 0) return { name: "inicio igual a la versión anterior", ok: true, detail: "no hay escenas iniciales sin cambios para comparar" };
    const frames = states.slice(0, same).reduce((sum, scene) => sum + frameCount(scene.durationMs), 0);
    const result = await sameStart(this.deps.exec, before, final, frames);
    return { name: "inicio igual a la versión anterior", ok: result.same, detail: result.same ? `${same} escena(s), ${frames} cuadros idénticos a la v${version.parentVersion}` : `difiere en el cuadro ${result.firstDifference ?? 0} de ${frames}` };
  }

  private saveFiles(version: StudioVersion, plan: StudioPlan, final: string, light: string, cover: string, srt: string | undefined): StudioFiles {
    const now = this.now();
    const name = slug(plan.title);
    const save = (path: string, file: string, mediaType: string) => {
      const saved = this.deps.attachments.save({ name: file, mediaType, data: readFileSync(path) }, now);
      if (!saved) throw new StudioError(`El archivo ${file} pesa más de lo que JARVIS guarda (${Math.round(statSync(path).size / 1048576)} MB).`);
      return saved;
    };
    const full = save(final, `${name}-v${version.version}.mp4`, "video/mp4");
    if (this.deps.store.get(version.studioId)?.ownerName !== EXTERNAL_SOURCE) saveToTransfers(this.deps.transfers, { sender: "Estudio de video", name: `${name}-v${version.version}.mp4`, mediaType: "video/mp4", sourcePath: final }, now);
    return {
      full: full.id,
      light: save(light, `${name}-v${version.version}-liviano.mp4`, "video/mp4").id,
      thumbnail: save(cover, `${name}-v${version.version}.jpg`, "image/jpeg").id,
      ...(srt ? { srt: save(srt, `${name}-v${version.version}.srt`, "application/x-subrip").id } : {}),
      size: full.size,
    };
  }

  private notifyDraft(version: StudioVersion, plan: StudioPlan): void {
    const outline = plan.scenes.map((scene, index) => `${index + 1}. ${scene.name} (${(scene.durationMs / 1000).toFixed(1)} s)${scene.narration ? `: «${scene.narration.text}»` : ""}`).join("\n");
    const card = this.deps.store.card(version.studioId, version.version);
    this.notify(version, "draft", `Guion de «${plan.title}» (${formatDuration(totalMs(plan))}, ${plan.format}):\n${outline}\nDecime si lo apruebo o qué cambio.`, card ? [card] : [], "El guion de tu video está listo para revisar.");
  }

  private notifyReady(version: StudioVersion, durationMs: number, problems: string[]): void {
    const card = this.deps.store.card(version.studioId, version.version);
    const title = card?.title ?? "video";
    const warn = problems.length > 0 ? ` No quedó perfecto: ${problems.join("; ")}.` : "";
    this.notify(version, "ready", `Listo el video «${title}» (${formatDuration(durationMs)}, versión ${version.version}).${warn}`, card ? [card] : [], "Tu video está listo.");
  }

  private notifyFailed(version: StudioVersion, error: string): void {
    const card = this.deps.store.card(version.studioId, version.version);
    this.notify(version, "failed", `No pude terminar el video «${card?.title ?? "sin título"}»: ${error}`, card ? [card] : [], "No pude terminar un video.");
  }

  private notify(version: StudioVersion, outcome: string, text: string, cards: NonNullable<ReturnType<StudioStore["card"]>>[], body: string): void {
    if (this.deps.store.get(version.studioId)?.ownerName === EXTERNAL_SOURCE) return;
    const outbox = new Outbox(this.deps.db);
    const key = `studio:${version.studioId}:${version.version}:${outcome}`;
    const now = this.now();
    outbox.enqueue({ kind: "chat_message", dedupeKey: `${key}:chat`, payload: { text, cards } }, now);
    outbox.enqueue({ kind: "push", dedupeKey: `${key}:push`, payload: { title: NOTIFICATION_TITLE, category: "creations", body, tag: key, url: "/" } }, now);
  }
}
