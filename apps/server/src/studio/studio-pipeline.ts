import { setTimeout as sleep } from "node:timers/promises";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { layerSources, STUDIO_FPS, STUDIO_SIZES, type Scene, type StudioPlan } from "@jarvis/contracts";
import { boardTimes, captionGroups, captionLane, captionLimits, groupsToSrt, outsideSafeArea, type SceneAsset, type SceneWord } from "@jarvis/video/studio";
import type { AttachmentStore } from "../attachments/attachment-store.js";
import type { Db } from "../db/database.js";
import { NOTIFICATION_TITLE } from "../push/notification.js";
import { saveToTransfers, type TransferSink } from "../transfers/transfer-output.js";
import { formatDuration } from "../videos/video-paths.js";
import { lightVersion, thumbnail, type Exec } from "../videos/video-qa.js";
import { serveFolder } from "../videos/video-render.js";
import { Outbox } from "../worker/outbox.js";
import { CaptureError, outlineOf, recordCaptures } from "./capture.js";
import { extractFrames, MIN_SCORE, reviewChecked, settledVerdict, type EarlierReview, type ReviewFrame, type ReviewVerdict } from "./review.js";
import { NeedsReplan, retouchPlan, type Retouch, type RetouchScope } from "./retouch.js";
import { allowedAttachments, canonical, frameCount, frameMs, normalizePlan, longestIdle, madeForAds, MAX_IDLE_MS, planIssues, totalMs, sceneKey } from "./plan.js";
import { planVideo, resolveStyle, retryable, type PlannerDeps } from "./planner.js";
import { drawPictures, type Materials, type PlannerAttachment } from "./materials.js";
import { fetchWebImages, imageQueries, type WebImage } from "./web-images.js";
import { readOvanteBrand } from "./ovante-brand.js";
import { anchorToWords } from "./anchors.js";
import { DIRECT_EDIT } from "./edits.js";
import { isBoard, layerTexts } from "./layer-texts.js";
import { songNamed } from "./music-catalog.js";
import { musicNote, snapToBeats, type MusicBed, type MusicLibrary } from "./music.js";
import { readWavMono, speechGain, synthSfx, writeMix, type MixTrack } from "./sound.js";
import { assemble, checkStudioFile, drawnFaults, emptyStretches, frozenStretches, masterMix, RENDER_ENGINE, renderScenes, sameStart, segmentPath, type QaCheck, type SceneRender } from "./studio-render.js";
import { EXTERNAL_SOURCE, STUDIO_STAGE_STARTS, type StudioFiles, type StudioSceneState, type StudioStore, type StudioUsage, type StudioVersion } from "./studio-store.js";
import type { StudioVoices, StudioNarration, VoiceEngine } from "./voice.js";
import { completionFailure } from "../runtime/provider-router.js";
import { SpeechUnavailableError } from "../voice/types.js";
import type { PronunciationStore } from "./pronunciations.js";
import { hearNarration, hearVideo, matchSpeech, MIN_LIKENESS, startsOrEndsCut, type SpeechTranscriber } from "./speech-check.js";
import { directedLines } from "./voice-direction.js";

export const STUDIO_LEASE_MS = 10 * 60_000;
const RENDER_TIMEOUT_MS = 90 * 60_000;
const ELEVENLABS_USD_PER_CHARACTER = 0.00008;
const CAPTURE_ENGINE = "capture-1";
const CAPTURE_RETRIES = 2;
const RECENT_VIDEOS = 6;
/** The first look and two corrections: past that a person decides better than another try. */
const REVIEW_ROUNDS = 3;
const REVIEW_BUDGET_MS = 40 * 60_000;
const WAITING_STAGE = "Esperando cupo de la IA: sigue solo";
const QUOTA_WAIT_MS = 60_000;
const QUOTA_PATIENCE_MS = 20 * 60 * 60_000;
const REVIEW_WAITS_MS = [60_000, 3 * 60_000, 5 * 60_000];
const MEND_WAIT_MS = 60_000;
const VOICE_TAKES = 4;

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
  /** Listens to the narration to check it says the script. */
  transcriber?: SpeechTranscriber;
  /** How the voice says the words it gets wrong. */
  pronunciations?: Pick<PronunciationStore, "rulesFor">;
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
  wait?: (ms: number) => Promise<unknown>;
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
  /** Whether the voice says the script, when it could be heard. */
  speech?: QaCheck;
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
 * with no narration, or the last one before it, keeps its plan, and one that asks for air after its phrase gets it.
 */
export function takeTiming(scenes: Scene[], takes: StudioNarration[], spoken: number[]): Map<number, { durationMs: number; delayMs: number }> {
  const timing = new Map<number, { durationMs: number; delayMs: number }>();
  if (takes.length === 0 || takes.some((take) => take.takeStartMs === undefined || take.words.length === 0)) return timing;
  for (const [position, index] of spoken.entries()) {
    const take = takes[position]!;
    const next = takes[position + 1];
    const continues = next !== undefined && spoken[position + 1] === index + 1;
    const start = frameMs(take.takeStartMs!);
    const hold = scenes[index]!.narration?.holdMs ?? 0;
    const natural = continues ? frameMs(next.takeStartMs! + hold) - start : Math.max(frameMs(take.words[take.words.length - 1]!.toMs + TAIL_MS + hold), scenes[index]!.durationMs);
    timing.set(index, { durationMs: Math.max(500, natural), delayMs: Math.max(0, Math.round(take.takeStartMs! - start)) });
  }
  return timing;
}

/** Low enough for the pause to stay under what the check accepts after its cut moves to the nearest beat. */
const PAUSE_MS = 1100;
const CLOSING_MS = 1800;
const SETTLE_MS = 1200;

/** Shortens the scenes whose voice ends long before they do: a pause in the middle sounds chopped and a closing with nothing left to say freezes. */
export function tightened(scenes: Scene[], words: readonly (readonly SceneWord[])[]): Scene[] {
  return scenes.map((scene, index) => {
    const said = words[index]?.at(-1)?.toMs;
    const closing = index === scenes.length - 1;
    const next = words[index + 1]?.[0]?.fromMs;
    if (said === undefined || (!closing && next === undefined)) return scene;
    const pause = closing ? CLOSING_MS : PAUSE_MS - next!;
    if (scene.durationMs - said <= pause + (closing ? 700 : 50)) return scene;
    const shown = Math.max(0, ...scene.layers.map((layer) => layer.fromMs ?? 0), ...scene.layers.filter(isBoard).flatMap((board) => boardTimes(board, words[index] ?? [])).filter((ms) => ms < scene.durationMs)) + SETTLE_MS;
    return { ...scene, durationMs: Math.min(scene.durationMs, frameMs(Math.max(said + pause, shown))) };
  });
}

/** The narrated scenes that leave the voice silent too long before the next phrase, with how long. */
export function silentGaps(scenes: readonly Scene[], words: readonly (readonly SceneWord[])[]): { id: string; ms: number }[] {
  return scenes.flatMap((scene, index) => {
    const said = words[index]?.at(-1);
    const next = words[index + 1]?.[0];
    const ms = said && next ? scene.durationMs - said.toMs + next.fromMs : 0;
    return ms > MAX_GAP_MS ? [{ id: scene.id, ms }] : [];
  });
}

const MAX_AIR_MS = 600;
const ENDS_SENTENCE = /[.!?…]["»)]?$/;

/** Spreads the time a narrated video is short of what was asked as air after its sentences, where it sounds natural and lets the picture be read. */
export function airToReach(scenes: Scene[], takes: StudioNarration[], spoken: number[], seconds: number | undefined): Scene[] {
  const timing = takeTiming(scenes, takes, spoken);
  if (!seconds || timing.size === 0) return scenes;
  const total = scenes.reduce((sum, scene, index) => sum + (timing.get(index)?.durationMs ?? scene.durationMs), 0);
  const missing = seconds * 1000 - total;
  if (missing < seconds * 1000 * 0.05) return scenes;
  const able = spoken.filter((index) => index < scenes.length - 1 && ENDS_SENTENCE.test(scenes[index]!.narration!.text.trim()));
  const extra = Math.min(MAX_AIR_MS, Math.round(missing / Math.max(1, able.length)));
  return scenes.map((scene, index) => (able.includes(index) && scene.narration ? { ...scene, durationMs: scene.durationMs + extra, narration: { ...scene.narration, holdMs: Math.min(4000, (scene.narration.holdMs ?? 0) + extra) } } : scene));
}

/** What a changed build starts from: whatever did not change is taken from there instead of being made again. */
interface Source {
  /** Where its voices are, the newest first. */
  folders: string[];
  plan: StudioPlan;
  speech?: QaCheck;
  /** The cuts stay where they are although a scene got longer. */
  keepCuts?: boolean;
}

interface SavedVoice {
  text: string;
  engine: string;
  voiceId: string | null;
  model?: string;
  take?: number;
  durationMs: number;
  characters: number;
  words: StudioNarration["words"];
}

const REVIEW_CHECK = "dirección de arte";
const SPEECH_CHECK = "la voz dice el guion";
const FROZEN_CHECK = "sin tramos congelados";
const IDLE_CHECK = "siempre pasa algo";
const FLOW_CHECK = "la voz corre seguida";
const MAX_GAP_MS = 1500;
const EMPTY_CHECK = "sin pantallas vacías";
const MIN_EMPTY_SECONDS = 0.5;
const GRAVE_EMPTY_MS = 900;
const HEARD_CHECK = "se entiende con la música";
const CUT_CHECK = "la voz no se corta";
const ONE_BREATH = 2;
const SAFE_CHECK = "textos en la zona segura";
const DRAWN_CHECK = "nada cortado ni encimado";
const FILLED_CHECK = "lo importante se ve grande";
const COVERED_CHECK = "subtítulos sin tapar nada";
const LENGTH_CHECK = "duración pedida";
const MAX_FROZEN_SECONDS = 4;
const FAILURE_FIXES: Record<string, string> = {
  [SPEECH_CHECK]: "reescribí esas palabras de otra forma, fácil de decir en voz alta",
  [IDLE_CHECK]: "hacé que algo entre, cambie o se marque con lo que se va diciendo (atWord) en ese tramo, o partí la escena con una nueva; un acercamiento lento no alcanza",
  [FROZEN_CHECK]: "acortá durationMs hasta que quede quieta menos de 3 s, o dale vida con un movimiento lento de cámara o un elemento que entre después",
  [EMPTY_CHECK]: "hacé que el panel o el elemento principal de la escena que empieza ahí esté desde fromMs 0 con opacidad 1, sin entrada lenta; solo los detalles entran después",
  [HEARD_CHECK]: "bajá audio.music.level y sacá los efectos (cues) que suenan mientras se habla; si falta una palabra, regrabá esa frase",
  [CUT_CHECK]: "volvé a grabar la voz de esas frases con edit y voice",
  [SAFE_CHECK]: "acercá esos textos al centro o bajá el zoom de la cámara",
  [DRAWN_CHECK]: "sacá elementos, acortá el texto o agrandá su size y dale más lugar en su contenedor",
  [FILLED_CHECK]: "agrandalo: más w o h, grow 1, o un recorte más cercano del dibujo (box más chica)",
  [FLOW_CHECK]: "bajá durationMs y narration.holdMs de esas escenas hasta que la voz calle menos de un segundo antes de la frase siguiente; no estires otras para compensar; si ahí entra algo tarde, adelantá su fromMs",
  [LENGTH_CHECK]: "si quedó largo, bajá durationMs donde sobre aire o acortá frases; si quedó corto, sumá una frase con algo concreto, salvo que el guion venga dado; nunca lo estires con silencio",
};

interface Reviewed {
  built: Built;
  checks: QaCheck[];
  notes: string[];
  score?: number;
}

interface Judged {
  built: Built;
  checks: QaCheck[];
  verdict?: ReviewVerdict;
}

const RETOUCHED_AT_ONCE = 3;
const RETOUCHES_BEFORE_REDESIGN = 1;

/** Where the next correction starts from: the best look found so far of each scene, with what is still wrong in it. */
interface Base {
  plan: StudioPlan;
  verdict: ReviewVerdict;
  frames: ReviewFrame[];
}

const graves = (verdict: ReviewVerdict) => verdict.issues.filter((issue) => issue.severity === "grave").length;

function isBetter(next: ReviewVerdict, best: ReviewVerdict): boolean {
  if (next.ok !== best.ok) return next.ok;
  return graves(next) !== graves(best) ? graves(next) < graves(best) : (next.score ?? 0) > (best.score ?? 0);
}

/** A failure that was measured is mended in the same loop as what the art director saw; a grave one also stops the video. */
function withFailures(verdict: ReviewVerdict, checks: readonly QaCheck[]): ReviewVerdict {
  const failures = checks
    .filter((check) => !check.ok && (check.grave || FAILURE_FIXES[check.name]))
    .flatMap((check) => (check.scenes ?? ["todo"]).map((scene) => ({ scene, problem: `${check.name}: ${check.detail}`.slice(0, 400), fix: FAILURE_FIXES[check.name] ?? "cambiá el plan para que esta medición dé bien", severity: check.grave ? ("grave" as const) : ("leve" as const) })));
  const fresh = failures.filter((failure) => !verdict.issues.some((issue) => issue.scene === failure.scene && issue.problem === failure.problem));
  return { ...verdict, ok: verdict.ok && failures.every((failure) => failure.severity !== "grave"), issues: [...fresh, ...verdict.issues] };
}

/** On a direct edit only the scenes it touches are judged, and only a grave problem stops it: the rest was already accepted. */
function editVerdict(verdict: ReviewVerdict, kept: readonly string[]): ReviewVerdict {
  const issues = verdict.issues.filter((issue) => !kept.includes(issue.scene));
  return { ...verdict, issues, ok: issues.every((issue) => issue.severity !== "grave") };
}

const PICTURE_CHECKS = [IDLE_CHECK, FROZEN_CHECK, EMPTY_CHECK, SAFE_CHECK, COVERED_CHECK, LENGTH_CHECK];

/** On a direct edit what was already in the picture is not a reason to stop it: the person saw it and asked for something else. */
export function editChecks(checks: QaCheck[], kept: readonly string[]): QaCheck[] {
  return checks.map((check) => (check.grave && PICTURE_CHECKS.includes(check.name) && (check.scenes ?? []).every((id) => kept.includes(id)) ? { ...check, grave: false } : check));
}

const picture = ({ layers, background }: Scene): string => canonical({ background, layers: layers.map((layer) => ({ ...layer, fromMs: undefined, toMs: undefined })) });

/** The scenes that show the same as before, whatever happened to their voice or to the style of the captions. */
export function samePicture(before: StudioPlan, after: StudioPlan): string[] {
  if (canonical({ ...before.captions, style: undefined }) !== canonical({ ...after.captions, style: undefined })) return [];
  const shown = new Map(before.scenes.map((scene) => [scene.id, picture(scene)]));
  return after.scenes.filter((scene) => shown.get(scene.id) === picture(scene)).map((scene) => scene.id);
}

/** A corrected plan with the scenes that were already accepted as they were, but the ones that had to be mended. */
function keepAccepted(current: StudioPlan, fixed: StudioPlan, kept: readonly string[], mended: readonly string[] = []): StudioPlan {
  return { ...fixed, scenes: fixed.scenes.map((scene) => (kept.includes(scene.id) && !mended.includes(scene.id) ? (current.scenes.find((item) => item.id === scene.id) ?? scene) : scene)) };
}

/** Takes from a corrected plan only how the edited scenes look, with or without captions: what is said, how long it lasts and the other scenes stay. */
export function onlyLooks(current: StudioPlan, fixed: StudioPlan, kept: readonly string[]): StudioPlan {
  return {
    ...current,
    scenes: current.scenes.map((scene) => {
      const next = fixed.scenes.find((item) => item.id === scene.id);
      return next && !kept.includes(scene.id) ? { ...scene, layers: next.layers, background: next.background, captions: next.captions } : scene;
    }),
  };
}

const weight = ({ issues }: ReviewVerdict, sceneId: string) => issues.filter((issue) => issue.scene === sceneId).reduce((sum, issue) => sum + (issue.severity === "grave" ? 100 : 1), 0);

/** The scenes a correction may touch: the ones with a grave problem or, when there is none, the few with the most to improve; nothing when it is about the whole video. */
export function scenesToFix(plan: StudioPlan, verdict: ReviewVerdict): string[] | undefined {
  const grave = verdict.issues.filter((issue) => issue.severity === "grave");
  const named = [...new Set((grave.length > 0 ? grave : verdict.issues).map((issue) => issue.scene))];
  if (named.length === 0 || !named.every((id) => plan.scenes.some((scene) => scene.id === id))) return undefined;
  return grave.length > 0 ? named : named.toSorted((a, b) => weight(verdict, b) - weight(verdict, a)).slice(0, RETOUCHED_AT_ONCE);
}

/** What is known of a look after a later one: a grave problem seen only now in a scene that is still the same was there all along. */
export function hindsight(known: ReviewVerdict, plan: StudioPlan, later: { plan: StudioPlan; verdict: ReviewVerdict }): ReviewVerdict {
  const changed = new Set(changedScenes(plan, later.plan));
  const missed = later.verdict.issues.filter(
    (issue) => issue.severity === "grave" && plan.scenes.some((scene) => scene.id === issue.scene) && !changed.has(issue.scene) && !known.issues.some((old) => old.scene === issue.scene && old.severity === "grave"),
  );
  return missed.length > 0 ? { ...known, ok: false, issues: [...missed, ...known.issues] } : known;
}

/** Joins a correction with what there was, scene by scene: each one stays as it looked best, so a try can only add. */
export function bestOfEach(before: Base, tried: Base): Base {
  const base = { ...before, verdict: hindsight(before.verdict, before.plan, tried) };
  const same = base.plan.scenes.length === tried.plan.scenes.length && base.plan.scenes.every((scene, i) => scene.id === tried.plan.scenes[i]!.id);
  const whole = (verdict: ReviewVerdict) => verdict.issues.filter((issue) => issue.severity === "grave" && !base.plan.scenes.some((scene) => scene.id === issue.scene)).length;
  if (!same || whole(base.verdict) > 0 || whole(tried.verdict) > 0) return isBetter(tried.verdict, base.verdict) ? tried : base;
  const won = new Set(base.plan.scenes.filter((scene) => weight(tried.verdict, scene.id) < weight(base.verdict, scene.id)).map((scene) => scene.id));
  return {
    plan: { ...base.plan, scenes: base.plan.scenes.map((scene, i) => (won.has(scene.id) ? tried.plan.scenes[i]! : scene)) },
    verdict: { ...(isBetter(tried.verdict, base.verdict) ? tried.verdict : base.verdict), issues: [...base.verdict.issues.filter((issue) => !won.has(issue.scene)), ...tried.verdict.issues.filter((issue) => won.has(issue.scene))] },
    frames: [...base.frames.filter((frame) => !won.has(frame.sceneId)), ...tried.frames.filter((frame) => won.has(frame.sceneId))],
  };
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
    .map((scene) => scene.id);
}

/** The scenes that are not the same in two plans. */
function changedScenes(before: StudioPlan, after: StudioPlan): string[] {
  return after.scenes.filter((scene, index) => canonical(scene) !== canonical(before.scenes[index])).map((scene) => scene.id);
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
    this.waitedMs = 0;
    const dir = join(this.deps.studioDir, studioId);
    const vdir = join(dir, `v${version.version}`);
    mkdirSync(vdir, { recursive: true, mode: 0o700 });
    const usage: StudioUsage = { engine: RENDER_ENGINE, costUsd: 0 };
    try {
      let plan = version.plan;
      if (!plan) {
        plan = version.parentVersion ? await this.revise(version, usage, vdir) : await this.plan(version, usage);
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
          plan = await this.plan(version, usage, { plan, instruction: `La grabación de la aplicación falló: ${error.message}. ${attempt + 1 < CAPTURE_RETRIES ? "Corregí los pasos de esa captura (los textos tienen que ser exactamente los que se ven en pantalla) o usá otra forma de mostrarla." : "No la grabes más: sacá esa captura y dibujá esa pantalla con formas y textos."}` });
        }
      }
      if (this.deps.store.finish(studioId, version.version, result, this.now())) this.notifyReady(version, result.durationMs, result.qa.checks.filter((check) => !check.ok));
      this.deps.log.info({ studioId, version: version.version, ...result.usage }, "studio ready");
    } catch (error) {
      const message = error instanceof Error ? error.message : "error desconocido";
      if (message === "cancelled") return;
      const shown = error instanceof StudioError ? message : completionFailure(error) ? "La IA no respondió y el video quedó sin hacer. Pedilo de nuevo en un rato." : "Algo falló al hacer el video. Pedilo de nuevo.";
      const status = this.deps.store.fail(studioId, version.version, shown, !(error instanceof StudioError), this.now());
      this.deps.log.warn({ studioId, version: version.version, status, err: message.slice(0, 200) }, "studio failed");
      if (status === "failed") this.notifyFailed(version, shown);
    }
  }

  private advance(version: StudioVersion, status: "planning" | "voice" | "render" | "mix" | "verify", stage: string, progress: number): boolean {
    return this.deps.store.stage(version.studioId, version.version, status, stage, progress, this.now(), STUDIO_LEASE_MS);
  }

  private waitedMs = 0;

  /** The same model, except that running out of quota makes the video wait where it is instead of failing or settling for less. */
  private patient<T extends PlannerDeps>(version: StudioVersion, planner: T): T {
    const complete: PlannerDeps["complete"] = async (request, signal) => {
      const { status, stage, progress } = this.deps.store.version(version.studioId, version.version) ?? version;
      const show = (label: string) => {
        if (!this.advance(version, status as Parameters<StudioPipeline["advance"]>[1], label, progress)) throw new Error("cancelled");
      };
      for (let waited = false; ; waited = true) {
        try {
          const answer = await planner.complete(request, signal);
          if (waited) show(stage);
          return answer;
        } catch (error) {
          if (!completionFailure(error) || this.waitedMs >= QUOTA_PATIENCE_MS) throw error;
          if (!waited) this.deps.log.warn({ studioId: version.studioId, version: version.version }, "studio waiting for the model");
          show(WAITING_STAGE);
          await (this.deps.wait ?? sleep)(QUOTA_WAIT_MS);
          this.waitedMs += QUOTA_WAIT_MS;
        }
      }
    };
    return { ...planner, complete };
  }

  private readonly found = new Map<string, WebImage[]>();
  private readonly unfound = new Set<string>();

  /** Makes the change a person asked for as retouches of the version they saw; only what cannot be done that way is planned again. */
  private async revise(version: StudioVersion, usage: StudioUsage, vdir: string): Promise<StudioPlan> {
    const parent = this.parentOf(version);
    if (!parent?.plan || !version.instruction || !this.deps.planner) return this.plan(version, usage);
    if (!this.advance(version, "planning", "Viendo qué hay que cambiar", STUDIO_STAGE_STARTS.planning)) throw new Error("cancelled");
    const started = Date.now();
    try {
      const { plan: before } = parent;
      const video = this.deliveredVideo(parent, vdir);
      const folder = join(vdir, "look-0");
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const frames = video ? await extractFrames(this.deps.exec, video, folder, before) : [];
      const touched = version.keep?.length ? before.scenes.map((scene) => scene.id).filter((id) => !version.keep!.includes(id)) : undefined;
      const { plan, edits } = await retouchPlan(this.patient(version, this.deps.planner), { request: version.request, plan: before, asked: version.instruction, ...(touched ? { touched } : {}), redesign: [], frames, materials: await this.materials(version), tried: new Map(), signal: new AbortController().signal });
      this.deps.log.info({ studioId: version.studioId, version: version.version, edits: edits.map((edit) => edit.do) }, "studio revision retouched");
      this.deps.store.savePlan(version.studioId, version.version, plan, plan.notes, this.now());
      usage.planMs = Date.now() - started;
      return plan;
    } catch (error) {
      if (completionFailure(error) || (error instanceof Error && error.message === "cancelled")) throw error;
      this.deps.log.warn({ studioId: version.studioId, replan: error instanceof NeedsReplan, err: error instanceof Error ? error.message.slice(0, 200) : "revise" }, "studio revision planned again");
      return this.plan(version, usage);
    }
  }

  /** The file a person got of a finished version, which may be one of its corrections. */
  private deliveredVideo(parent: StudioVersion, vdir: string): string | undefined {
    const stored = parent.files.full ? this.deps.attachments.read(parent.files.full) : undefined;
    if (!stored) return undefined;
    const path = join(vdir, "before.mp4");
    writeFileSync(path, stored.data, { mode: 0o600 });
    return path;
  }

  /** The pictures the request needs from the web, looked up once per version. */
  private readonly prepared = new Map<string, Materials>();

  /** The brand, the files (with what they look like), the applications and the web images of a video: one table for who writes, corrects and reviews it. */
  private async materials(version: StudioVersion): Promise<Materials> {
    const key = `${version.studioId}:${version.version}`;
    const kept = this.prepared.get(key);
    if (kept) return kept;
    if (this.prepared.size > 20) this.prepared.clear();
    const { store } = this.deps;
    const brand = store.get(version.studioId)?.ownerName === EXTERNAL_SOURCE ? readOvanteBrand(this.deps.studioDir, this.deps.attachments) : store.brand();
    const parent = version.parentVersion ? store.version(version.studioId, version.parentVersion) : undefined;
    const allowed = allowedAttachments(version.request, brand, parent?.plan);
    const web = await this.webImages(version);
    for (const image of web) allowed.add(image.id);
    const credits = new Map(web.map((image) => [image.id, `«${image.title}», imagen de internet para «${image.query}»`]));
    const files = [...allowed].flatMap((id) => {
      const stored = this.deps.attachments.read(id);
      return stored ? [{ id, name: credits.get(id) ?? stored.attachment.name, kind: kindOf(stored.attachment.mediaType), data: stored.data }] : [];
    });
    const apps = version.request.apps ?? [];
    const outlines: Record<string, string> = {};
    for (const app of apps) {
      const outline = await (this.deps.outline ?? outlineOf)(app.url, { allowedUrls: apps.map((item) => item.url) });
      if (outline) outlines[app.url] = outline;
    }
    const materials: Materials = {
      ...(brand ? { brand } : {}),
      attachments: files.map(({ id, name, kind }) => ({ id, name, kind })),
      pictures: await drawPictures(this.deps.exec, join(this.deps.studioDir, version.studioId, "materials"), files),
      outlines,
      has: (id) => allowed.has(id) && Boolean(this.deps.attachments.get(id)),
    };
    this.prepared.set(key, materials);
    return materials;
  }

  private async webImages(version: StudioVersion): Promise<WebImage[]> {
    const key = `${version.studioId}:${version.version}`;
    const kept = this.found.get(key);
    if (kept) return kept;
    const planner = this.deps.planner && this.patient(version, this.deps.planner);
    if (!planner || this.isDirectEdit(version)) return [];
    if (this.found.size > 50) {
      this.found.clear();
      this.unfound.clear();
    }
    const controller = new AbortController();
    const queries = await imageQueries(planner.complete, [version.instruction, version.request.request].filter(Boolean).join("\n\n"), controller.signal, planner.model);
    const images = queries.length > 0 ? await fetchWebImages(queries, this.deps.attachments, this.now()) : [];
    if (queries.length > 0 && images.length === 0) this.unfound.add(key);
    this.found.set(key, images);
    return images;
  }

  private async plan(version: StudioVersion, usage: StudioUsage, feedback?: { plan: StudioPlan; instruction: string }): Promise<StudioPlan> {
    const planner = this.deps.planner && this.patient(version, this.deps.planner);
    if (!planner) throw new StudioError("El estudio no tiene un modelo configurado para escribir el guion.");
    const store = this.deps.store;
    const parent = version.parentVersion ? store.version(version.studioId, version.parentVersion) : undefined;
    const materials = await this.materials(version);
    const controller = new AbortController();
    const watch = setInterval(() => {
      if (!store.isWorking(version.studioId, version.version)) controller.abort();
    }, 2000);
    const started = Date.now();
    try {
      const { plan: written } = await planVideo(planner, {
        ...materials,
        request: version.request,
        recentSongs: this.recentSongs(version.studioId),
        ...(this.deps.music ? { songs: this.deps.music.liked() } : {}),
        ...(feedback ? { previous: { plan: feedback.plan, instruction: feedback.instruction, keep: version.keep ?? [] } } : parent?.plan && version.instruction ? { previous: { plan: parent.plan, instruction: version.instruction, keep: version.keep ?? [] } } : {}),
        signal: controller.signal,
      });
      const plan = await this.checked(version, planner, written, materials, controller.signal);
      const styled = resolveStyle(plan, materials.brand, version.request.useBrand);
      for (const image of await this.webImages(version)) if (styled.scenes.some((scene) => scene.layers.some((layer) => layerSources(layer).includes(image.id)))) styled.notes = [...styled.notes, `Imagen de internet: ${image.credit}`].slice(0, 8);
      if (this.unfound.has(`${version.studioId}:${version.version}`)) styled.notes = ["No encontré imágenes de internet de uso libre para este pedido: las escenas van dibujadas. Si tenés fotos propias, adjuntalas.", ...styled.notes].slice(0, 8);
      store.savePlan(version.studioId, version.version, styled, styled.notes, this.now());
      usage.planMs = Date.now() - started;
      usage.provider = planner.providerName ?? "claude";
      if (planner.model) usage.model = planner.model;
      return styled;
    } catch (error) {
      if (controller.signal.aborted) throw new Error("cancelled", { cause: error });
      throw error;
    } finally {
      clearInterval(watch);
    }
  }

  /** Mends with a few retouches what the checks find in a new plan, before anything is recorded or drawn. */
  private async checked(version: StudioVersion, planner: PlannerDeps, plan: StudioPlan, materials: Materials, signal: AbortSignal): Promise<StudioPlan> {
    const problems = retryable(planIssues(plan, materials.has ? { has: materials.has } : undefined, version.request));
    if (problems.length === 0) return plan;
    if (!this.advance(version, "planning", "Ajustando el guion y el diseño", STUDIO_STAGE_STARTS.planning)) throw new Error("cancelled");
    try {
      const issues = problems.map((problem) => ({ scene: /^Escena «([^»]+)»/.exec(problem)?.[1] ?? "todo", problem, fix: "", severity: "grave" as const }));
      const fixed = await retouchPlan(planner, { request: version.request, plan, verdict: { ok: false, issues }, redesign: [], frames: [], materials, tried: new Map(), signal });
      return fixed.plan;
    } catch (error) {
      if (signal.aborted || completionFailure(error)) throw error;
      this.deps.log.warn({ studioId: version.studioId, err: error instanceof Error ? error.message.slice(0, 200) : "check" }, "studio plan left as written");
      return plan;
    }
  }

  /** The songs of the last videos, so a feed does not sound like one long video. */
  private recentSongs(studioId: string): string[] {
    const songs = this.deps.store
      .list(RECENT_VIDEOS + 1, true)
      .filter((studio) => studio.id !== studioId)
      .map((studio) => this.deps.store.version(studio.id)?.plan?.audio.music.query)
      .filter((title) => title !== undefined && songNamed(title) !== undefined);
    return [...new Set(songs)] as string[];
  }

  private async produce(version: StudioVersion, initial: StudioPlan, dir: string, vdir: string, usage: StudioUsage, started: number): Promise<{ files: StudioFiles; qa: { passed: boolean; checks: QaCheck[] }; usage: StudioUsage; durationMs: number }> {
    const { store } = this.deps;
    const { studioId } = version;
    let built = await this.build(version, initial, dir, vdir, usage);
    const reviews = await this.reviewLoop(version, built, dir, vdir, usage);
    built = reviews.built;
    this.keepVoices(dirname(built.final), vdir);
    const { plan, audio, states, final, durationMs } = built;
    if (reviews.notes.length > 0) {
      built.notes.push(...reviews.notes);
      store.savePlan(studioId, version.version, plan, built.notes, this.now());
    }
    const verifyStart = Date.now();
    const { checks } = reviews;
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
    return { files, qa: { passed: checks.every((check) => check.ok), checks, ...(reviews.score !== undefined ? { score: reviews.score } : {}) }, usage, durationMs: Math.round(durationMs) };
  }

  private async build(version: StudioVersion, initial: StudioPlan, dir: string, vdir: string, usage: StudioUsage, mending?: Source): Promise<Built> {
    const source = mending ?? this.revisionSource(version, initial, vdir);
    const { store } = this.deps;
    const { studioId } = version;
    const parentPlanIssues = planIssues(initial, { has: (id) => Boolean(this.deps.attachments.get(id)) }, version.request);
    if (parentPlanIssues.errors.length > 0) throw new StudioError(`El plan no se puede renderizar: ${parentPlanIssues.errors.slice(0, 3).join(" ")}`);
    const notes = [...initial.notes];

    if (!this.advance(version, "voice", "Grabando la voz", STUDIO_STAGE_STARTS.voice)) throw new Error("cancelled");
    const voiceStart = Date.now();
    const voiced = await this.voice(version, normalizePlan(initial), vdir, usage, notes, source);
    usage.voiceMs = Date.now() - voiceStart;
    const { audio } = voiced;
    const anchored = { ...normalizePlan(voiced.plan), scenes: normalizePlan(voiced.plan).scenes.map((scene, index) => anchorToWords(scene, audio[index]!.words)) };
    const { plan, bed } = await this.music(version, anchored, audio, notes, source, voiced.fresh ?? false);
    if (!mending || !this.isDirectEdit(version)) store.savePlan(studioId, version.version, plan, notes, this.now());

    const captured = await this.captures(version, plan, dir, source !== undefined);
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
    return { plan, audio, scenes, states, mix, final, size, durationMs, segmentsDir, notes, ...(voiced.speech ?? source?.speech ? { speech: voiced.speech ?? source?.speech } : {}) };
  }

  private parentOf(version: StudioVersion): StudioVersion | undefined {
    return version.parentVersion ? this.deps.store.version(version.studioId, version.parentVersion) : undefined;
  }

  private isDirectEdit(version: StudioVersion): boolean {
    return Boolean(version.parentVersion && version.instruction?.startsWith(DIRECT_EDIT));
  }

  /** What a new version of a video starts from: its voice, scenes and recordings are reused, unless it says something else altogether. */
  private revisionSource(version: StudioVersion, plan: StudioPlan, vdir: string): Source | undefined {
    const before = this.parentOf(version)?.plan;
    if (!before) return undefined;
    const source = { folders: [join(vdir, "..", `v${version.parentVersion}`)], plan: before };
    if (this.isDirectEdit(version)) return { ...source, keepCuts: true };
    const said = new Map(before.scenes.map((scene) => [scene.id, scene.narration?.text]));
    const same = plan.scenes.filter((scene) => said.has(scene.id) && said.get(scene.id) === scene.narration?.text).length;
    return before.format === plan.format && same * 2 >= plan.scenes.length ? source : undefined;
  }

  /** The scenes of a new version that were already accepted in the one before: they are not judged or touched again. */
  private accepted(version: StudioVersion, plan: StudioPlan, vdir: string): string[] | undefined {
    const source = this.revisionSource(version, plan, vdir);
    if (!source) return undefined;
    if (this.isDirectEdit(version)) return [...new Set([...(version.keep ?? []), ...samePicture(source.plan, plan)])];
    const before = new Map(source.plan.scenes.map((scene) => [scene.id, canonical(scene)]));
    return plan.scenes.filter((scene) => before.get(scene.id) === canonical(scene)).map((scene) => scene.id);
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
    const best = plan.scenes.findLast((scene) => scene.layers.some((layer) => layerTexts(layer).length > 0)) ?? plan.scenes[0]!;
    const index = plan.scenes.indexOf(best);
    return Math.max(0, this.startOf(plan, index) + best.durationMs - 400);
  }

  /** Records the narration of every scene, lengthening a scene when its voice would be cut. */
  private async voice(version: StudioVersion, plan: StudioPlan, vdir: string, usage: StudioUsage, notes: string[], source = this.revisionSource(version, plan, vdir)): Promise<{ plan: StudioPlan; audio: SceneAudio[]; speech?: QaCheck; fresh?: boolean }> {
    const wanted = plan.audio.voice !== "none" && plan.scenes.some((scene) => scene.narration);
    const audio: SceneAudio[] = plan.scenes.map(() => ({ words: [] }));
    if (!wanted) return { plan, audio };
    const engine = this.deps.voices.choose(plan.audio.voice, version.request.voiceId, { profile: plan.audio.profile, pronunciations: this.deps.pronunciations?.rulesFor(version.request.client) ?? [] });
    if (!engine) {
      notes.push("No hay una voz configurada en el servidor: el video salió sin narración.");
      return { plan: { ...plan, audio: { ...plan.audio, voice: "none" } }, audio };
    }
    const spoken = plan.scenes.flatMap((scene, index) => (scene.narration ? [index] : []));
    const kept = source ? this.keptVoices(plan, spoken, source.folders, engine) : new Map<number, { meta: SavedVoice; path: string }>();
    const alone: string[] = [];
    let takes: StudioNarration[] = [];
    let speech: QaCheck | undefined;
    if (kept.size > 0) {
      for (const [position, index] of spoken.entries()) {
        const saved = kept.get(index);
        if (saved) {
          takes.push({ path: saved.path, durationMs: saved.meta.durationMs, words: saved.meta.words, characters: saved.meta.characters, cached: true, engine: engine.id, ...(saved.meta.model ? { model: saved.meta.model } : {}) });
          continue;
        }
        takes.push(await this.recordAlone(engine, plan, spoken, position));
        alone.push(plan.scenes[index]!.name);
      }
      if (alone.length > 0) speech = (await this.hear(plan, spoken, takes)).check;
    } else {
      ({ takes, speech } = await this.recordScript(engine, plan, spoken));
    }
    if (!this.advance(version, "voice", "Grabando la voz", STUDIO_STAGE_STARTS.render)) throw new Error("cancelled");
    const aired = kept.size > 0 ? plan.scenes : airToReach(plan.scenes, takes, spoken, version.request.durationSeconds);
    const timed = kept.size > 0 ? new Map<number, { durationMs: number; delayMs: number }>() : takeTiming(aired, takes, spoken);
    const scenes: Scene[] = [];
    let characters = 0;
    let cached = 0;
    for (const [index, scene] of aired.entries()) {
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
      const saidUntil = delay + (narration.words.at(-1)?.toMs ?? 0);
      if (reused && durationMs < saidUntil - 1) durationMs = frameMs(saidUntil + 100);
      else if (kept.size > 0 && !reused) durationMs = Math.max(scene.durationMs, frameMs(delay + narration.durationMs + 450));
      else if (!led && !reused && need > durationMs) {
        durationMs = frameMs(need);
        notes.push(`La escena «${scene.name}» se alargó a ${(durationMs / 1000).toFixed(1)} s para que entre la narración.`);
      }
      audio[index] = { narration, words: narration.words.map((word) => ({ text: word.text, fromMs: word.fromMs + delay, toMs: word.toMs + delay })) };
      scenes.push({ ...scene, durationMs, narration: { ...scene.narration, delayMs: delay } });
      copyFileSync(narration.path, join(vdir, `voice-${index}.wav`));
      copyFileSync(narration.path, join(vdir, `voice-${scene.id}.wav`));
      const saved: SavedVoice = { text: scene.narration.text, engine: engine.id, voiceId: engine.voiceId, model: narration.model ?? engine.model, ...(scene.narration.take ? { take: scene.narration.take } : {}), durationMs: narration.durationMs, characters: narration.characters, words: narration.words };
      writeFileSync(join(vdir, `voice-${scene.id}.json`), JSON.stringify(saved), { mode: 0o600 });
    }
    if (timed.size > 0) notes.push("Los cortes de escena siguen a la voz: el relato corre sin pausas entre una escena y otra.");
    if (alone.length > 0) notes.push(`La voz de ${alone.map((name) => `«${name}»`).join(", ")} se grabó de nuevo, con las frases vecinas de contexto; el resto de la voz quedó como estaba.`);
    usage.ttsCharacters = characters;
    usage.ttsCachedCharacters = cached;
    const paced = this.isDirectEdit(version) && kept.size > 0 ? scenes : tightened(scenes, audio.map((item) => item.words));
    return { plan: { ...plan, scenes: paced }, audio, ...(speech ? { speech } : {}), fresh: kept.size === 0 };
  }

  /** The recordings of what a change comes from. When a phrase has to be recorded, the ones of another voice or model are left out, so the video never mixes two. */
  private keptVoices(plan: StudioPlan, spoken: number[], folders: readonly string[], engine: VoiceEngine): Map<number, { meta: SavedVoice; path: string }> {
    const same = new Map<number, { meta: SavedVoice; path: string }>();
    for (const index of spoken) {
      const { id, narration } = plan.scenes[index]!;
      const found = folders.map((folder) => this.savedVoice(folder, id)).find((item) => item && item.meta.engine === engine.id && item.meta.text === narration!.text && (item.meta.take ?? 0) === (narration!.take ?? 0));
      if (found) same.set(index, found);
    }
    if (same.size === spoken.length) return same;
    return new Map([...same].filter(([, { meta }]) => meta.voiceId === engine.voiceId && meta.model === engine.model));
  }

  /** Records one stretch together with its neighbours, so it keeps the tone of the story, and hands back only its part. */
  private async recordAlone(engine: VoiceEngine, plan: StudioPlan, spoken: number[], position: number): Promise<StudioNarration> {
    const from = Math.max(0, position - 1);
    const scenes = spoken.slice(from, position + 2).map((index) => plan.scenes[index]!);
    const own = position - from;
    try {
      const takes = await engine.narrateScript(directedLines(scenes, plan.audio.profile), { take: scenes[own]!.narration!.take ?? 0 });
      const { path, durationMs, words, cached, engine: id, model } = takes[own]!;
      return { path, durationMs, words, cached, engine: id, ...(model ? { model } : {}), characters: takes.reduce((sum, take) => sum + take.characters, 0) };
    } catch (failure) {
      throw new StudioError(failure instanceof Error ? failure.message : "No pude grabar la voz.");
    }
  }

  /** Records the whole script in one take, and again while what is heard is not the script; the closest take stays. */
  private async recordScript(engine: VoiceEngine, plan: StudioPlan, spoken: number[]): Promise<{ takes: StudioNarration[]; speech: QaCheck | undefined }> {
    const lines = directedLines(plan.scenes, plan.audio.profile);
    const asked = VOICE_TAKES * Math.max(0, ...spoken.map((index) => plan.scenes[index]!.narration!.take ?? 0));
    let first: StudioNarration[];
    try {
      first = await engine.narrateScript(lines, { take: asked });
    } catch (error) {
      if (error instanceof SpeechUnavailableError) throw new StudioError(error.message);
      const takes: StudioNarration[] = [];
      for (const position of spoken.keys()) takes.push(await this.recordAlone(engine, plan, spoken, position));
      return { takes, speech: (await this.hear(plan, spoken, takes)).check };
    }
    let best = { takes: first, ...(await this.hear(plan, spoken, first)) };
    for (let take = 1; take < VOICE_TAKES && best.likeness !== undefined && best.likeness < MIN_LIKENESS; take += 1) {
      const takes = await engine.narrateScript(lines, { take: asked + take }).catch(() => undefined);
      if (!takes) break;
      const next = { takes, ...(await this.hear(plan, spoken, takes)) };
      if ((next.likeness ?? 0) > best.likeness) best = next;
    }
    return { takes: best.takes, speech: best.check };
  }

  /** Transcribes the narration and compares it with the script. How each word is stressed is still for a person to hear. */
  private async hear(plan: StudioPlan, spoken: number[], takes: StudioNarration[]): Promise<{ likeness?: number; check?: QaCheck }> {
    if (!this.deps.transcriber) return {};
    try {
      const script = spoken.map((index) => plan.scenes[index]!.narration!.text).join(" ");
      const { likeness, missing, extra } = matchSpeech(script, await hearNarration(this.deps.transcriber, takes));
      const ok = likeness >= MIN_LIKENESS;
      const differences = [...(missing.length ? [`no se oye: ${missing.slice(0, 6).join(", ")}`] : []), ...(extra.length ? [`se oye de más: ${extra.slice(0, 6).join(", ")}`] : [])].join("; ");
      return { likeness, check: { name: SPEECH_CHECK, ok, grave: true, detail: `coincide en un ${Math.round(likeness * 100)} % con lo que se escucha${differences ? ` (${differences})` : ""}; la acentuación la confirma una persona` } };
    } catch (error) {
      this.deps.log.warn({ err: error instanceof Error ? error.message.slice(0, 200) : "hear" }, "studio speech check skipped");
      return { check: { name: SPEECH_CHECK, ok: false, detail: "no se pudo escuchar de forma automática" } };
    }
  }

  /** Records the plan's applications, or reuses the recordings an earlier version of the same spec made. */
  private async captures(version: StudioVersion, plan: StudioPlan, dir: string, reuse: boolean): Promise<Record<string, { path: string; digest: string }>> {
    if (plan.captures.length === 0) return {};
    const folder = join(dir, "captures");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const days = reuse ? [...new Set([this.now().toISOString().slice(0, 10), ...this.deps.store.versions(version.studioId).map((item) => item.createdAt.slice(0, 10))])] : [this.now().toISOString().slice(0, 10)];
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
      for (const source of layerSources(layer)) if (source.startsWith("capture:")) {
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

  /**
   * Reviews the finished video and mends it on its own, again and again, until it passes: with retouches to the scenes
   * that fail, always from the best look of each, and designing one anew only when retouching it did not help. The rounds and the time have a
   * limit, so a video nobody can fix ends up held for a person instead of going out or looping forever.
   */
  private async reviewLoop(version: StudioVersion, first: Built, dir: string, vdir: string, usage: StudioUsage): Promise<Reviewed> {
    const planner = this.deps.planner && this.patient(version, this.deps.planner);
    if (!planner || process.env.STUDIO_REVIEW === "off") return { built: first, checks: await this.inspect(version, first), notes: [] };
    const begun = Date.now() - this.waitedMs;
    const expired = () => Date.now() - this.waitedMs - begun > REVIEW_BUDGET_MS;
    let best: Judged | undefined;
    let base: Base | undefined;
    let built = first;
    let rounds = 0;
    let earlier: EarlierReview | undefined;
    const accepted = this.accepted(version, first.plan, vdir);
    const direct = this.isDirectEdit(version);
    const folders = [dirname(first.final)];
    const tried = new Map<string, Retouch[]>();
    const misses = new Map<string, number>();
    while (rounds < REVIEW_ROUNDS) {
      rounds += 1;
      if (!this.advance(version, "verify", rounds === 1 ? "El director de arte mira el video" : `Mirando la corrección ${rounds - 1}`, STUDIO_STAGE_STARTS.verify)) throw new Error("cancelled");
      const measured = await this.inspect(version, built);
      const checks = direct && accepted ? editChecks(measured, accepted) : measured;
      const seen = await this.judge(version, planner, built, join(vdir, `look-${rounds}`), earlier);
      if (!seen) {
        best ??= { built, checks };
        break;
      }
      const judged = { built, checks, verdict: withFailures(accepted ? editVerdict(seen.verdict, accepted) : seen.verdict, checks) };
      this.deps.log.info({ studioId: version.studioId, version: version.version, round: rounds, ok: judged.verdict.ok, score: judged.verdict.score, issues: judged.verdict.issues.map((issue) => `${issue.severity} ${issue.scene}: ${issue.problem.slice(0, 160)}`) }, "studio review");
      if (best?.verdict) best = { ...best, verdict: hindsight(best.verdict, best.built.plan, { plan: built.plan, verdict: judged.verdict }) };
      if (!best?.verdict || isBetter(judged.verdict, best.verdict)) best = judged;
      const seenNow = { plan: built.plan, verdict: judged.verdict, frames: seen.frames };
      const before: Base | undefined = base;
      base = before ? bestOfEach(before, seenNow) : seenNow;
      for (const { id } of base.plan.scenes) if (before && weight(base.verdict, id) < weight(before.verdict, id)) {
        tried.delete(id);
        misses.delete(id);
      }
      if ((best!.verdict!.ok && (best!.verdict!.score ?? 0) >= MIN_SCORE) || rounds === REVIEW_ROUNDS || expired()) break;
      const from: Base = base;
      let mended: Awaited<ReturnType<StudioPipeline["mend"]>>;
      let folder = "";
      const touched = scenesToFix(from.plan, from.verdict);
      if (direct && accepted && !from.plan.scenes.some((scene) => !accepted.includes(scene.id) && (touched ?? [scene.id]).includes(scene.id))) break;
      while (!mended && rounds < REVIEW_ROUNDS && !expired()) {
        const stuck = (touched ?? []).filter((id) => (misses.get(id) ?? 0) >= RETOUCHES_BEFORE_REDESIGN).slice(0, 1);
        folder = join(vdir, `fix-${rounds}`);
        mended = await this.mend(version, planner, from, { ...(touched ? { touched } : {}), redesign: stuck }, tried, { folders: [...folders], plan: from.plan, ...(best!.built.speech ? { speech: best!.built.speech } : {}) }, dir, folder, usage, accepted);
        for (const id of touched ?? []) misses.set(id, (misses.get(id) ?? 0) + 1);
        if (mended) break;
        rounds += 1;
        await (this.deps.wait ?? sleep)(MEND_WAIT_MS);
      }
      if (!mended) break;
      built = mended.built;
      folders.unshift(folder);
      for (const edit of mended.edits) if ("scene" in edit && typeof edit.scene === "string") tried.set(edit.scene, [...(tried.get(edit.scene) ?? []), edit]);
      earlier = { verdict: from.verdict, changed: changedScenes(from.plan, built.plan) };
    }
    const chosen = best!;
    this.restore(version, chosen.built);
    if (!chosen.verdict) {
      return { ...chosen, notes: ["El director de arte no pudo mirar el video esta vez: hay que revisarlo a mano."], checks: [...chosen.checks, { name: REVIEW_CHECK, ok: false, grave: true, detail: "no se pudo hacer: hay que mirarlo a mano" }] };
    }
    const { ok, score, issues } = chosen.verdict;
    const mark = score !== undefined ? `${score} puntos de 100` : "sin puntaje";
    const pending = issues.toSorted((a, b) => Number(b.severity === "grave") - Number(a.severity === "grave")).map((issue) => issue.problem).slice(0, 4).join("; ");
    const tries = rounds > 1 ? `, después de ${rounds - 1} ${rounds === 2 ? "corrección automática" : "correcciones automáticas"}` : "";
    return {
      built: chosen.built,
      notes: [`Dirección de arte: ${mark}${tries}.${pending ? ` ${ok ? "Para mejorar" : "Sin resolver"}: ${pending}.` : ""}`.slice(0, 300)],
      checks: [...chosen.checks, { name: REVIEW_CHECK, ok, grave: true, detail: `${mark}${tries}${pending ? `: ${pending}` : ""}` }],
      ...(score !== undefined ? { score } : {}),
    };
  }

  /** Has the editor retouch a build and makes only what changed; nothing when that try failed, so the loop can take another way. */
  private async mend(version: StudioVersion, planner: PlannerDeps, from: Base, scope: RetouchScope, tried: ReadonlyMap<string, Retouch[]>, source: Source, dir: string, folder: string, usage: StudioUsage, accepted?: string[]): Promise<{ built: Built; edits: Retouch[] } | undefined> {
    const names = from.plan.scenes.filter((scene) => scope.touched?.includes(scene.id)).map((scene) => `«${scene.name}»`);
    const doing = scope.redesign.length > 0 ? "Rediseñando" : "Retocando";
    if (!this.advance(version, "planning", `${doing} ${names.join(", ") || "lo que no pasó la revisión"}`.slice(0, 120), STUDIO_STAGE_STARTS.verify)) throw new Error("cancelled");
    try {
      const frames = from.frames.filter((frame) => !scope.touched || scope.touched.includes(frame.sceneId));
      const { plan, edits } = await retouchPlan(planner, { ...scope, request: version.request, plan: from.plan, verdict: from.verdict, frames, materials: await this.materials(version), tried, signal: new AbortController().signal });
      this.deps.log.info({ studioId: version.studioId, version: version.version, edits: edits.map((edit) => (!("scene" in edit) || typeof edit.scene !== "string" ? edit.do : `${edit.do} ${edit.scene}${"layer" in edit && edit.layer ? `/${typeof edit.layer === "string" ? edit.layer : edit.layer.id}` : ""}`)) }, "studio retouches");
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const built = await this.build(version, !accepted ? plan : this.isDirectEdit(version) ? onlyLooks(from.plan, plan, accepted) : keepAccepted(from.plan, plan, accepted, scope.touched), dir, folder, usage, source);
      return { built, edits };
    } catch (error) {
      if (error instanceof Error && error.message === "cancelled") throw error;
      this.deps.log.warn({ studioId: version.studioId, err: error instanceof Error ? error.message.slice(0, 200) : "fix" }, "studio review fix failed");
      return undefined;
    }
  }

  /** What can be measured on a build without a model: the file, the plan and whether the voice says the script. */
  private async inspect(version: StudioVersion, built: Built): Promise<QaCheck[]> {
    const { plan, audio, mix, final, size, durationMs, speech } = built;
    const file = await checkStudioFile({ exec: this.deps.exec, file: final, width: size.width, height: size.height, fps: STUDIO_FPS, durationMs, expectAudio: Boolean(mix) });
    const heard = audio.some((item) => item.narration) ? await this.heardCheck(plan, final) : undefined;
    return [...file, await this.frozenCheck(plan, final), await this.emptyCheck(plan, final), ...this.planChecks(plan, audio, version.request), ...this.drawnChecks(built), ...(speech ? [speech] : []), ...(heard ? [heard] : [])];
  }

  /** The scene on screen at an instant of the video. */
  private sceneAt(plan: StudioPlan, atMs: number): string {
    return (plan.scenes.findLast((_, index) => this.startOf(plan, index) <= atMs + 100) ?? plan.scenes[0]!).id;
  }

  /** Whether the picture is left with only its background, which the stills never show because they wait for a scene to settle. */
  private async emptyCheck(plan: StudioPlan, final: string): Promise<QaCheck> {
    const empty = await emptyStretches(this.deps.exec, final, MIN_EMPTY_SECONDS);
    const scenes = [...new Set(empty.map(({ fromMs, ms }) => this.sceneAt(plan, fromMs + ms / 2)))];
    return { name: EMPTY_CHECK, ok: empty.length === 0, grave: empty.some(({ ms }) => ms >= GRAVE_EMPTY_MS), ...(scenes.length ? { scenes } : {}), detail: empty.map(({ fromMs, ms }) => `${(ms / 1000).toFixed(1)} s con el fondo vacío desde el segundo ${(fromMs / 1000).toFixed(1)}`).join("; ") || "siempre hay algo en pantalla" };
  }

  /** Whether the script is understood in the finished video, with its cuts, its music and its effects. */
  private async heardCheck(plan: StudioPlan, final: string): Promise<QaCheck | undefined> {
    if (!this.deps.transcriber) return undefined;
    try {
      const script = plan.scenes.flatMap((scene) => (scene.narration ? [scene.narration.text] : [])).join(" ");
      const { likeness, missing } = matchSpeech(script, await hearVideo(this.deps.transcriber, this.deps.exec, final, dirname(final)));
      return { name: HEARD_CHECK, ok: likeness >= MIN_LIKENESS, grave: true, detail: `en el video terminado se entiende el ${Math.round(likeness * 100)} %${missing.length ? ` (no se oye: ${missing.slice(0, 6).join(", ")})` : ""}` };
    } catch (error) {
      this.deps.log.warn({ err: error instanceof Error ? error.message.slice(0, 200) : "hear" }, "studio listening skipped");
      return { name: HEARD_CHECK, ok: false, detail: "no se pudo escuchar de forma automática" };
    }
  }

  /** Whether some scene stays completely still for too long, which no still frame shows. */
  private async frozenCheck(plan: StudioPlan, final: string): Promise<QaCheck> {
    const frozen = await frozenStretches(this.deps.exec, final, MAX_FROZEN_SECONDS);
    const scenes = [...new Set(frozen.map(({ fromMs }) => this.sceneAt(plan, fromMs)))];
    const detail = frozen.map(({ fromMs, ms }) => `${(ms / 1000).toFixed(1)} s sin ningún movimiento desde el segundo ${(fromMs / 1000).toFixed(1)}`).join("; ");
    return { name: FROZEN_CHECK, ok: frozen.length === 0, grave: true, ...(scenes.length ? { scenes } : {}), detail: detail || `nada queda quieto más de ${MAX_FROZEN_SECONDS} s` };
  }

  /** The art director's verdict; when the model is not available it waits and asks again, for a video is not approved unseen. */
  private async judge(version: StudioVersion, planner: PlannerDeps, built: Built, folder: string, earlier?: EarlierReview): Promise<{ verdict: ReviewVerdict; frames: ReviewFrame[] } | undefined> {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const frames = await extractFrames(this.deps.exec, built.final, folder, built.plan, built.audio.map((item) => item.words));
    for (const waitMs of [...REVIEW_WAITS_MS, 0]) {
      try {
        const look = { frames, plan: built.plan, request: version.request.request, pictures: (await this.materials(version)).pictures ?? [], signal: new AbortController().signal };
        if (!earlier) return { verdict: await reviewChecked(planner, look), frames };
        return { verdict: settledVerdict(await reviewChecked(planner, { ...look, earlier }), earlier, built.plan.scenes.map((scene) => scene.id)), frames };
      } catch (error) {
        this.deps.log.warn({ studioId: version.studioId, err: error instanceof Error ? error.message.slice(0, 200) : "review" }, "studio review not available");
      }
      if (waitMs === 0) break;
      if (!this.advance(version, "verify", "Esperando al director de arte", STUDIO_STAGE_STARTS.verify)) throw new Error("cancelled");
      await (this.deps.wait ?? sleep)(waitMs);
    }
    return undefined;
  }

  /** Leaves the stored plan and scenes as those of the build that is delivered. */
  private restore(version: StudioVersion, built: Built): void {
    this.deps.store.savePlan(version.studioId, version.version, built.plan, built.notes, this.now());
    this.deps.store.saveScenes(version.studioId, version.version, built.states, totalMs(built.plan), this.now());
  }

  /** Finds the real track for the music and moves the cuts and effects onto its beats; without one the bed made of code plays. */
  private async music(version: StudioVersion, plan: StudioPlan, audio: SceneAudio[], notes: string[], before: Source | undefined, freshVoice: boolean): Promise<{ plan: StudioPlan; bed?: MusicBed }> {
    const { music } = plan.audio;
    const source = freshVoice ? undefined : before;
    const played = before?.plan.audio.music;
    const tune = (of: StudioPlan["audio"]["music"]) => JSON.stringify({ ...of, level: 0 });
    const sameTune = played !== undefined && tune(played) === tune(music);
    if (music.kind === "none" || !this.deps.music) return { plan };
    if (!this.advance(version, "voice", "Buscando la música", STUDIO_STAGE_STARTS.render)) throw new Error("cancelled");
    let bed: MusicBed | undefined;
    try {
      bed = await this.deps.music.prepare({ kind: music.kind, query: music.query, free: music.free, durationMs: totalMs(plan) + 2000, plannedBpm: music.bpm, keep: sameTune, avoid: sameTune ? undefined : played?.query });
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
    notes.push(musicNote(bed, music.free));
    if (bed.song) plan = { ...plan, audio: { ...plan.audio, music: { ...music, query: bed.song.title, free: true } } };
    const lengths = (item: StudioPlan) => item.scenes.map((scene) => scene.durationMs).join();
    const same = source && (source.keepCuts || (tune(source.plan.audio.music) === tune(plan.audio.music) && lengths(source.plan) === lengths(plan)));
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

  /** What the engine measured on the frames it drew, scene by scene. */
  private drawnChecks({ plan, scenes, segmentsDir }: Built): QaCheck[] {
    const faults = plan.scenes.flatMap((scene, index) => drawnFaults(segmentsDir, scenes[index]!.key).map((text) => ({ id: scene.id, text, small: text.startsWith("lo que importa") })));
    const check = (name: string, found: typeof faults, grave: boolean): QaCheck => ({ name, grave, ok: found.length === 0, ...(found.length ? { scenes: [...new Set(found.map(({ id }) => id))] } : {}), detail: found.map(({ id, text }) => `«${id}»: ${text}`).join("; ") || "medido sobre los cuadros dibujados" });
    return [check(DRAWN_CHECK, faults.filter(({ small }) => !small), true), check(FILLED_CHECK, faults.filter(({ small }) => small), false)];
  }

  private planChecks(plan: StudioPlan, audio: SceneAudio[], request: StudioVersion["request"]): QaCheck[] {
    const checks: QaCheck[] = [];
    const issues = planIssues(plan, undefined, request);
    checks.push({ name: "legibilidad en celular", grave: issues.errors.length > 0, ok: issues.errors.length === 0 && !issues.warnings.some((warning) => /contraste|borde/.test(warning)), detail: issues.errors.concat(issues.warnings.filter((warning) => /contraste|borde/.test(warning))).join(" ") || "textos de 3.2 o más, con contraste y dentro del cuadro" });
    const size = STUDIO_SIZES[plan.format];
    const hidden = plan.scenes.flatMap((scene) => outsideSafeArea(scene, size.width, size.height, madeForAds(plan)).map((text) => ({ id: scene.id, text })));
    checks.push({ name: SAFE_CHECK, ok: hidden.length === 0, ...(hidden.length ? { scenes: [...new Set(hidden.map(({ id }) => id))] } : {}), detail: hidden.map(({ id, text }) => `«${text.slice(0, 40)}» en «${id}»`).join(", ") || "nada queda debajo de la interfaz de la red" });
    const idle = plan.scenes.map((scene, index) => ({ id: scene.id, ms: longestIdle(scene, scene.durationMs, audio[index]!.words) })).filter(({ ms }) => ms > MAX_IDLE_MS);
    checks.push({ name: IDLE_CHECK, grave: true, ok: idle.length === 0, ...(idle.length ? { scenes: idle.map(({ id }) => id) } : {}), detail: idle.map(({ id, ms }) => `«${id}» pasa ${(ms / 1000).toFixed(1)} s sin que ocurra nada`).join(", ") || `nunca pasan más de ${MAX_IDLE_MS / 1000} s sin que algo cambie` });
    if (request.durationSeconds) {
      const seconds = totalMs(plan) / 1000;
      const off = Math.abs(seconds - request.durationSeconds) / request.durationSeconds;
      checks.push({ name: LENGTH_CHECK, ok: off <= 0.2, grave: off > 0.3 && (seconds > request.durationSeconds || plan.audio.voice === "none"), detail: `dura ${seconds.toFixed(1)} s y se pidieron ${request.durationSeconds} s` });
    }
    if (plan.captions.enabled) {
      const covered = coveringCaptions(plan, audio);
      checks.push({ name: COVERED_CHECK, grave: true, ok: covered.length === 0, ...(covered.length ? { scenes: covered } : {}), detail: covered.length ? `no queda una franja libre en: ${covered.map((id) => plan.scenes.find((scene) => scene.id === id)!.name).join(", ")}` : "todas las escenas habladas tienen una franja libre" });
    }
    const spoken = plan.scenes.flatMap((scene, index) => (audio[index]!.narration ? [{ scene, words: audio[index]!.words }] : []));
    if (spoken.length > 0) {
      const ordered = spoken.every(({ scene, words }) => words.every((word, i) => word.toMs > word.fromMs && word.fromMs >= (words[i - 1]?.fromMs ?? 0) && word.toMs <= scene.durationMs + 1));
      const cut = plan.scenes.filter((_, index) => audio[index]!.narration && startsOrEndsCut(audio[index]!.narration!.path)).map((scene) => scene.id);
      checks.push({ name: CUT_CHECK, grave: cut.length > ONE_BREATH, ok: cut.length === 0, ...(cut.length ? { scenes: cut } : {}), detail: cut.length ? `la frase empieza o termina en medio de un sonido en: ${cut.join(", ")}` : "cada frase empieza y termina en silencio" });
      const gaps = silentGaps(plan.scenes, audio.map((item) => item.words));
      checks.push({ name: FLOW_CHECK, grave: true, ok: gaps.length === 0, ...(gaps.length ? { scenes: gaps.map((gap) => gap.id) } : {}), detail: gaps.length ? `la voz se corta entre frases: ${gaps.map((gap) => `«${gap.id}» deja ${(gap.ms / 1000).toFixed(1)} s callados`).join(", ")}` : "sin huecos largos entre frases" });
      checks.push({ name: "voz y subtítulos sincronizados", grave: true, ok: ordered, detail: `${spoken.reduce((sum, item) => sum + item.words.length, 0)} palabras con tiempos dentro de su escena (medidos por la voz)` });
    }
    return checks;
  }

  /** For a revision: the stretch of unchanged scenes at the start must show the same pictures as the version it came from. */
  private async startCheck(version: StudioVersion, states: StudioSceneState[], final: string, vdir: string): Promise<QaCheck | undefined> {
    if (!version.parentVersion) return undefined;
    const parent = this.parentOf(version);
    const before = parent && this.deliveredVideo(parent, vdir);
    if (!parent || !before || parent.scenes.length === 0) return undefined;
    let same = 0;
    while (same < states.length && same < parent.scenes.length && states[same]!.key === parent.scenes[same]!.key) same++;
    if (same === 0) return { name: "inicio igual a la versión anterior", ok: true, detail: "no hay escenas iniciales sin cambios para comparar" };
    const frames = states.slice(0, same).reduce((sum, scene) => sum + frameCount(scene.durationMs), 0);
    const result = await sameStart(this.deps.exec, before, final, frames);
    rmSync(before, { force: true });
    return { name: "inicio igual a la versión anterior", ok: result.same, grave: true, detail: result.same ? `${same} escena(s), ${frames} cuadros idénticos a la v${version.parentVersion}` : `difiere en el cuadro ${result.firstDifference ?? 0} de ${frames}` };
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

  private notifyReady(version: StudioVersion, durationMs: number, problems: QaCheck[]): void {
    const card = this.deps.store.card(version.studioId, version.version);
    const name = `«${card?.title ?? "video"}» (${formatDuration(durationMs)}, versión ${version.version})`;
    const detail = problems.map((check) => `${check.name}: ${check.detail}`).join("; ");
    if (problems.some((check) => check.grave)) {
      this.notify(version, "ready", `El video ${name} quedó para revisar: ${detail}. Miralo y decime si lo aprobás o qué cambio.`, card ? [card] : [], "Un video quedó para revisar.");
      return;
    }
    this.notify(version, "ready", `Listo el video ${name}.${detail ? ` No quedó perfecto: ${detail}.` : ""}`, card ? [card] : [], "Tu video está listo.");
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
