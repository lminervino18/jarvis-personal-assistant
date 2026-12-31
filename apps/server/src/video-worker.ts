import { existsSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { ModelProviderId, ModelRuntime } from "@jarvis/contracts";
import { AttachmentStore } from "./attachments/attachment-store.js";
import { openMigratedDatabase } from "./db/database.js";
import { warpHealer } from "./downloads/warp-control.js";
import { MediaDownloader } from "./downloads/media-downloader.js";
import { EDIT_LEASE_MS, EditPipeline } from "./edits/edit-pipeline.js";
import { EditStore } from "./edits/edit-store.js";
import { run } from "./edits/media.js";
import { createLogger } from "./logger.js";
import { AntigravityAccountMonitor, AntigravityRuntime, safeAntigravityEnv } from "./runtime/antigravity-runtime.js";
import { ClaudeAccounts } from "./runtime/claude-accounts.js";
import { ClaudeAgentRuntime } from "./runtime/claude-runtime.js";
import { CodexRuntime } from "./runtime/codex-runtime.js";
import { ProviderRouter } from "./runtime/provider-router.js";
import { ProviderSettingsStore, ProviderStateStore } from "./runtime/provider-routes.js";
import { MusicLibrary } from "./studio/music.js";
import { YoutubeMusic } from "./studio/music-youtube.js";
import { STUDIO_LEASE_MS, StudioPipeline } from "./studio/studio-pipeline.js";
import { StudioStore } from "./studio/studio-store.js";
import { PronunciationStore } from "./studio/pronunciations.js";
import { StudioVoices, voiceSettingsFromEnv } from "./studio/voice.js";
import { TransferStore } from "./transfers/transfer-store.js";
import { narratorFromEnv } from "./videos/narrator.js";
import { LEASE_MS, VideoPipeline } from "./videos/video-pipeline.js";
import { defaultExec } from "./videos/video-qa.js";
import { VideoStore } from "./videos/video-store.js";
import { DesignReviewQueue } from "./design/review-queue.js";
import { runReview } from "./design/review-run.js";
import { OpenAiCompatibleStt } from "./voice/openai-stt.js";
import { createVoiceServices } from "./voice/providers.js";
import { SPEND_FILE, SpendStore } from "./spend/spend-store.js";

const Env = z.object({
  DATA_DIR: z.string().default("./data"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  VIDEO_BUNDLE_DIR: z.string().default("/app/video-bundle"),
  VIDEO_POLL_SECONDS: z.coerce.number().int().min(1).max(60).default(3),
  TIMEZONE: z.string().default("America/Argentina/Buenos_Aires"),
  CLAUDE_CODE_OAUTH_TOKEN: z.string().optional(),
  CLAUDE_ACCOUNTS_DIR: z.string().optional(),
  CLAUDE_MODEL: z.string().min(1).default("claude-sonnet-5-5"),
  STUDIO_MODEL: z.string().optional().transform((value) => value || undefined),
  STUDIO_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  EDITOR_MODEL: z.string().optional().transform((value) => value || undefined),
  EDITOR_FACES_SCRIPT: z.string().default("/app/editor/faces.py"),
  EDITOR_FACES_MODEL: z.string().default("/app/editor/face_detection_yunet_2023mar.onnx"),
  EDITOR_MOTION_SCRIPT: z.string().default("/app/editor/motion.py"),
});

const env = Env.parse(process.env);
const logger = createLogger(env.LOG_LEVEL);
const dataDir = resolve(env.DATA_DIR);
const db = openMigratedDatabase(join(dataDir, "jarvis.db"));
const store = new VideoStore(db);
const heartbeat = process.env.VIDEO_HEARTBEAT_FILE ?? "/tmp/video-heartbeat";

const narrator = narratorFromEnv(process.env, join(dataDir, "videos", "cache", "tts"), process.env.ELEVENLABS_VIDEO_MODEL || "eleven_v3");
if (!narrator) logger.error("video worker needs ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID; videos stay queued");

const spend = new SpendStore(join(dataDir, SPEND_FILE), env.TIMEZONE);
const stt = createVoiceServices(process.env, { allowFixtures: false, onSttAudio: (provider, seconds) => provider === "groq" && spend.recordGroqAudio(seconds) }).stt;
const pipeline = narrator
  ? new VideoPipeline({
      db,
      store,
      attachments: new AttachmentStore(db, join(dataDir, "attachments")),
      transfers: { store: new TransferStore(db), dir: join(dataDir, "transfers") },
      narrator,
      ...(stt instanceof OpenAiCompatibleStt ? { stt } : {}),
      exec: defaultExec,
      bundleDir: env.VIDEO_BUNDLE_DIR,
      videosDir: join(dataDir, "videos"),
      log: logger,
    })
  : undefined;

const edits = new EditStore(db);
const providerSettingsPath = join(dataDir, "ai-providers.json");
const providerState = new ProviderStateStore(join(dataDir, "ai-video-provider-state.json"));
const claudeAccounts = new ClaudeAccounts({
  listPath: join(dataDir, "claude-accounts.json"),
  statePath: join(dataDir, "claude-account-video-state.json"),
  ...(env.CLAUDE_ACCOUNTS_DIR ? { root: resolve(env.CLAUDE_ACCOUNTS_DIR) } : {}),
});
const claude = env.CLAUDE_CODE_OAUTH_TOKEN
  ? new ClaudeAgentRuntime({
      workspaceDir: "/tmp/editor-claude",
      configDir: "/home/jarvis/.claude-editor",
      oauthToken: env.CLAUDE_CODE_OAUTH_TOKEN,
      accounts: claudeAccounts,
      timezone: env.TIMEZONE,
      model: env.CLAUDE_MODEL,
      maxTurns: 1,
      allowOverage: false,
      systemPrompt: () => "",
      toolsetFor: () => {
        throw new Error("the video editor has no tools");
      },
    })
  : undefined;
const codexBinary = process.env.CODEX_BINARY ?? "codex";
const codexAvailable = Boolean(process.env.CODEX_BRIDGE_SOCKET) || spawnSync(codexBinary, ["--version"], { timeout: 3_000 }).status === 0;
const codex = codexAvailable
  ? new CodexRuntime({ binary: codexBinary, cwd: "/tmp/editor-codex", ...(process.env.CODEX_MODEL ? { model: process.env.CODEX_MODEL } : {}), systemPrompt: () => "" })
  : undefined;
const antigravityBinary = process.env.ANTIGRAVITY_BINARY ?? "agy";
const antigravityAvailable = spawnSync(antigravityBinary, ["--version"], { env: safeAntigravityEnv(), timeout: 3_000 }).status === 0;
const antigravity = antigravityAvailable
  ? new AntigravityRuntime({
      binary: antigravityBinary,
      cwd: "/tmp/editor-antigravity",
      monitor: new AntigravityAccountMonitor(antigravityBinary),
      family: () => new ProviderSettingsStore(providerSettingsPath).get().antigravityFamily,
      systemPrompt: () => "",
    })
  : undefined;
const editorProviders: Partial<Record<ModelProviderId, ModelRuntime>> = {
  ...(claude ? { claude } : {}),
  ...(codex ? { codex } : {}),
  ...(antigravity ? { antigravity } : {}),
};
const editorRouter = Object.keys(editorProviders).length > 0
  ? new ProviderRouter(editorProviders, () => undefined, new ProviderSettingsStore(providerSettingsPath).get(), Date.now, providerState.read(), (state) => providerState.save(state))
  : undefined;
if (!editorRouter) logger.error("video editor needs CLAUDE_CODE_OAUTH_TOKEN, Codex, or Antigravity; edits stay queued");
const editor = editorRouter
  ? new EditPipeline({
      db,
      store: edits,
      attachments: new AttachmentStore(db, join(dataDir, "attachments")),
      transfers: { store: new TransferStore(db), dir: join(dataDir, "transfers") },
      run,
      ...(stt instanceof OpenAiCompatibleStt ? { transcriber: stt } : {}),
      complete: (request, signal) => {
        editorRouter.configure(new ProviderSettingsStore(providerSettingsPath).get());
        return editorRouter.complete(request, signal);
      },
      model: env.EDITOR_MODEL ?? env.CLAUDE_MODEL,
      editsDir: join(dataDir, "edits"),
      bundleDir: env.VIDEO_BUNDLE_DIR,
      ...(existsSync(env.EDITOR_FACES_SCRIPT) && existsSync(env.EDITOR_FACES_MODEL) ? { faces: { script: env.EDITOR_FACES_SCRIPT, model: env.EDITOR_FACES_MODEL } } : {}),
      ...(existsSync(env.EDITOR_MOTION_SCRIPT) ? { motionScript: env.EDITOR_MOTION_SCRIPT } : {}),
      log: logger,
    })
  : undefined;

const ytdlpBin = process.env.YTDLP_BIN;
const musicDownloader =
  ytdlpBin && existsSync(ytdlpBin)
    ? new MediaDownloader({
        bin: ytdlpBin,
        cacheDir: join(dataDir, "yt-dlp-cache"),
        maxBytes: 200 * 1024 ** 2,
        timeoutMs: 10 * 60_000,
        ...(process.env.YTDLP_YOUTUBE_PROXY ? { youtubeProxy: process.env.YTDLP_YOUTUBE_PROXY, heal: warpHealer(process.env.YTDLP_WARP_CONTROL ?? "http://warp:40001") } : {}),
        ...(process.env.YTDLP_COOKIES_FILE ? { cookiesFile: process.env.YTDLP_COOKIES_FILE } : {}),
      })
    : undefined;
const studioStore = new StudioStore(db);
const studio = new StudioPipeline({
  db,
  store: studioStore,
  attachments: new AttachmentStore(db, join(dataDir, "attachments")),
  transfers: { store: new TransferStore(db), dir: join(dataDir, "transfers") },
  ...(editorRouter
    ? {
        planner: {
          complete: (request, signal) => {
            editorRouter.configure(new ProviderSettingsStore(providerSettingsPath).get());
            return editorRouter.complete(request, signal);
          },
          model: env.STUDIO_MODEL ?? env.CLAUDE_MODEL,
          providerName: "claude",
        },
      }
    : {}),
  ...(stt instanceof OpenAiCompatibleStt ? { transcriber: stt } : {}),
  pronunciations: new PronunciationStore(db),
  voices: new StudioVoices(voiceSettingsFromEnv(process.env), join(dataDir, "studio", "voice")),
  ...(musicDownloader ? { music: new MusicLibrary(join(dataDir, "studio", "music"), new YoutubeMusic(musicDownloader), defaultExec) } : {}),
  exec: defaultExec,
  bundleDir: env.VIDEO_BUNDLE_DIR,
  studioDir: join(dataDir, "studio"),
  concurrency: env.STUDIO_CONCURRENCY,
  log: logger,
});

const reviews = new DesignReviewQueue(db, join(dataDir, "design", "reviews"));
let stopping = false;
let timer: NodeJS.Timeout | undefined;
let reviewTimer: NodeJS.Timeout | undefined;
let cycle: Promise<void> = Promise.resolve();
let reviewCycle: Promise<void> = Promise.resolve();

async function runReviewCycle(): Promise<void> {
  try {
    const job = reviews.claimNext(new Date());
    if (job) await runReview(reviews, job);
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : "unknown" }, "design review cycle failed");
  }
}

function scheduleReviews(): void {
  if (stopping) return;
  reviewTimer = setTimeout(() => {
    reviewCycle = runReviewCycle().then(scheduleReviews);
  }, 1000);
}

async function runCycle(): Promise<void> {
  try {
    writeFileSync(heartbeat, String(Date.now()));
    const version = pipeline ? store.claimNext(new Date(), LEASE_MS) : undefined;
    if (version && pipeline) {
      logger.info({ videoId: version.videoId, version: version.version, attempt: version.attempts }, "video started");
      const beat = setInterval(() => writeFileSync(heartbeat, String(Date.now())), 15_000);
      await pipeline.run(version).finally(() => clearInterval(beat));
      return;
    }
    const edit = editor ? edits.claimNext(new Date(), EDIT_LEASE_MS) : undefined;
    if (edit && editor) {
      logger.info({ editId: edit.editId, version: edit.version, attempt: edit.attempts }, "edit started");
      const beat = setInterval(() => writeFileSync(heartbeat, String(Date.now())), 15_000);
      await editor.run(edit).finally(() => clearInterval(beat));
      return;
    }
    const clip = stopping ? undefined : studioStore.claimNext(new Date(), STUDIO_LEASE_MS);
    if (clip) {
      logger.info({ studioId: clip.studioId, version: clip.version, attempt: clip.attempts }, "studio started");
      const beat = setInterval(() => writeFileSync(heartbeat, String(Date.now())), 15_000);
      await studio.run(clip).finally(() => clearInterval(beat));
    }
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : "unknown" }, "video cycle failed");
  }
}

function schedule(): void {
  if (stopping) return;
  timer = setTimeout(() => {
    cycle = runCycle().then(schedule);
  }, env.VIDEO_POLL_SECONDS * 1000);
}

const shutdown = async (signal: string) => {
  logger.info({ signal }, "video worker shutting down");
  stopping = true;
  studioStore.requeueWorking(new Date());
  clearTimeout(timer);
  clearTimeout(reviewTimer);
  await cycle;
  await reviewCycle;
  db.close();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

logger.info({ bundle: env.VIDEO_BUNDLE_DIR }, "video worker started");
cycle = runCycle().then(schedule);
reviewCycle = runReviewCycle().then(scheduleReviews);
