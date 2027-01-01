import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { join, resolve } from "node:path";
import { builtinTools, type ModelRuntime } from "@jarvis/contracts";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { AccountPlanUsage, registerUsageRoutes } from "./runtime/plan-usage.js";
import { ClaudeAccounts, ORIGINAL_ACCOUNT } from "./runtime/claude-accounts.js";
import { registerClaudeAccountRoutes } from "./runtime/claude-account-routes.js";
import { SPEND_FILE, SpendStore } from "./spend/spend-store.js";
import { readVultr, SpendSecret } from "./spend/vultr.js";
import { cutproCredits, githubPlan, vercelPlan } from "./spend/watched.js";
import { parseCredentials, readCloudflare, validAccountId } from "./spend/cloudflare.js";
import { readElevenLabsPlan, registerSpendRoutes } from "./spend/spend-routes.js";
import { AppStatusSource, registerAppStatusRoutes } from "./app-status/app-status.js";
import { bundledClaudeBinary, ClaudeAccountLinker } from "./runtime/claude-login.js";
import { buildRuntimeEnv } from "./runtime/runtime-env.js";
import { CodexRuntime } from "./runtime/codex-runtime.js";
import { AntigravityAccountMonitor, AntigravityRuntime, safeAntigravityEnv } from "./runtime/antigravity-runtime.js";
import { ProviderRouter, type ProviderId } from "./runtime/provider-router.js";
import { providerCheckpoint } from "./runtime/provider-checkpoint.js";
import { CodexAccountMonitor, ProviderSettingsStore, ProviderStateStore, registerProviderRoutes } from "./runtime/provider-routes.js";
import { NOTIFICATION_SETTINGS_FILE, NotificationSettingsStore, registerNotificationSettingsRoutes } from "./push/notification-settings.js";
import { BuildChatService } from "./build-chat/build-chat-service.js";
import { saveBuildFiles } from "./build-chat/build-files.js";
import { buildRepoSource } from "./build-chat/build-repos.js";
import { iosRecovery } from "./build-chat/ios-recovery.js";
import { testflightRelease } from "./build-chat/testflight-release.js";
import { AzureLink } from "./build-chat/azure-link.js";
import { registerAzureRoutes } from "./build-chat/azure-routes.js";
import { registerSecretRoutes } from "./build-chat/secret-routes.js";
import { IosRelease } from "./build-chat/ios-release.js";
import { BuildChatStore } from "./build-chat/build-chat-store.js";
import { BuildWatch } from "./build-chat/build-watch.js";
import { CallLog } from "./voice/call-log.js";
import { FastLaneRuntime, loadFastLaneConfig } from "./voice/fast-lane.js";
import { fastLaneContext } from "./voice/fast-lane-context.js";
import { FastLaneSetting, registerFastLaneRoutes } from "./voice/fast-lane-setting.js";
import { registerVoiceDiagnosticsRoutes } from "./voice/voice-diagnostics.js";
import { GoogleCalendarSync } from "./agenda/google-calendar-sync.js";
import { ImageService } from "./images/image-service.js";
import { CodexImages } from "./images/codex-image.js";
import { AiVideoService } from "./ai-videos/ai-video-service.js";
import { WhatsAppOutbox } from "./integrations/whatsapp/outbox.js";
import { ProjectShipper } from "./projects/project-shipper.js";
import { RepoProjects } from "./projects/repo-projects.js";
import { createConnections } from "./integrations/connections.js";
import { createProductProviders } from "./integrations/product-providers.js";
import { ProductAccess } from "./projects/product-access.js";
import { ProductResources } from "./projects/product-resources.js";
import { shareToken } from "./integrations/shared-token.js";
import { VercelError } from "./integrations/vercel/vercel-client.js";
import { registerTransferRoutes } from "./transfers/transfer-routes.js";
import { RecordingVault } from "./voice/recording-vault.js";
import { recoverRecordings } from "./voice/recording-recovery.js";
import { TransferStore } from "./transfers/transfer-store.js";
import { TransferGallery } from "./transfers/transfer-gallery.js";
import { TransferPreviews } from "./transfers/transfer-previews.js";
import { MediaConverter } from "./downloads/media-converter.js";
import { MediaDownloader } from "./downloads/media-downloader.js";
import { LinkPreviews } from "./web/link-preview.js";
import { registerLinkPreviewRoutes } from "./web/link-preview-routes.js";
import { safeFetch } from "./web/safe-fetch.js";
import { MarketShelf } from "./web/market-listings.js";
import { WebReader } from "./web/web-reader.js";
import { currentDownloadCard } from "./downloads/download-card.js";
import { MediaChoices } from "./downloads/media-choices.js";
import { MediaQueue } from "./downloads/media-queue.js";
import { BeelupSource } from "./downloads/beelup.js";
import { warpHealer } from "./downloads/warp-control.js";
import { YtDlpUpdater } from "./downloads/ytdlp-updater.js";
import { DriveUploads } from "./integrations/drive/drive-uploads.js";
import { MomentFinder } from "./downloads/moment-finder.js";
import { ownerAnswer, ownerMentionPrompt, sarcasticReplier, WhatsAppWatcher, whatsappCallNote, type MentionRequest } from "./integrations/whatsapp/watcher.js";
import { BridgeMonitor } from "./integrations/whatsapp/bridge-monitor.js";
import { Welcome } from "./welcome/welcome.js";
import { registerWelcomeRoutes } from "./welcome/welcome-routes.js";
import { TransferSender } from "./transfers/transfer-delivery.js";
import { readDiskUsage } from "./worker/disk-watch.js";
import { TokenCipher } from "./crypto/token-cipher.js";
import { ConversationStore } from "./conversation/conversation-store.js";
import { ConversationHub } from "./conversation/hub.js";
import { ConversationOrchestrator } from "./conversation/orchestrator.js";
import { PendingTurnStore } from "./conversation/pending-turn-store.js";
import { PendingTurnRecovery } from "./conversation/pending-turn-recovery.js";
import { TurnToolRegistry } from "./conversation/turn-tool-registry.js";
import { openMigratedDatabase, workMigrations } from "./db/database.js";
import { registerProjectRoutes } from "./deliverables/project-routes.js";
import { projectsView } from "./deliverables/projects-view.js";
import { bearerToken, registerDeviceRoutes } from "./devices/device-gateway.js";
import { MeetingStore } from "./extension/meeting-store.js";
import { registerExtensionRoutes } from "./extension/extension-routes.js";
import { ContactStore } from "./agenda/contacts-store.js";
import { registerContactRoutes } from "./agenda/contacts-routes.js";
import { registerCalendarRoutes } from "./agenda/calendar-routes.js";
import { DeviceStore } from "./devices/device-store.js";
import { createGmailIntegration } from "./integrations/gmail/setup.js";
import { createInvoicing } from "./arca/arca-setup.js";
import { registerInvoiceRoutes } from "./arca/invoice-routes.js";
import { PairingStore } from "./integrations/whatsapp/pairing-store.js";
import { WhatsAppStatusSource } from "./integrations/whatsapp/status.js";
import { YoutubeService } from "./integrations/youtube/youtube-service.js";
import { ClaudeAgentRuntime, type Effort } from "./runtime/claude-runtime.js";
import { ScriptedRuntime } from "./runtime/scripted-runtime.js";
import { defaultAssistantDir, loadAssistantContext } from "./runtime/system-prompt.js";
import { createLogger } from "./logger.js";
import { CalendarStore } from "./agenda/calendar-store.js";
import { AttachmentStore } from "./attachments/attachment-store.js";
import { MemoryStore } from "./memory/memory-store.js";
import { registerAttachmentRoutes } from "./attachments/attachment-routes.js";
import { DesignIdentityStore } from "./design/identity-store.js";
import { DesignReviewQueue } from "./design/review-queue.js";
import { StudioStore } from "./studio/studio-store.js";
import { ensureOvanteLogo } from "./studio/ovante-logo.js";
import { registerExternalStudioRoutes, UPLOAD_KEEP_DAYS, UPLOAD_PREFIX } from "./studio/external-routes.js";
import { VoiceCatalog } from "./studio/voice-catalog.js";
import { STUDIO_MODEL } from "./studio/voice.js";
import { PronunciationStore } from "./studio/pronunciations.js";
import { registerStudioRoutes } from "./studio/studio-routes.js";
import { registerVideoRoutes } from "./videos/video-routes.js";
import { registerEditRoutes } from "./edits/edit-routes.js";
import { relayOps } from "./ops/server-ops.js";
import { answerAccountRequests } from "./build-chat/account-api.js";
import { EditStore } from "./edits/edit-store.js";
import { VideoStore } from "./videos/video-store.js";
import { sendRequestedVideos, sendVideo } from "./videos/video-delivery.js";
import { narratorFromEnv } from "./videos/narrator.js";
import { defaultExec } from "./videos/video-qa.js";
import { stickerFromPicture } from "./tools/sticker-tools.js";
import { VoiceNoteMaker } from "./voice/voice-note.js";
import { ChatStudies, studyFollowUpPrompt } from "./integrations/whatsapp/chat-study.js";
import { analyzeFile } from "./files/file-analysis.js";
import { FileLinks } from "./files/file-links.js";
import { baileysDownload, WhatsAppFiles } from "./files/whatsapp-files.js";
import { PageService } from "./pages/page-service.js";
import { PageStore } from "./pages/page-store.js";
import { buildPagesServer } from "./pages/pages-server.js";
import { PublicationSpool } from "./publisher/spool.js";
import { registerAppRoutes } from "./apps/app-routes.js";
import { retireGuidePages } from "./extension/guide-pages.js";
import { registerPublicationRoutes } from "./publications/publication-routes.js";
import { Publications } from "./publications/publications.js";
import { AppService } from "./apps/app-service.js";
import { AppSpool } from "./apps/app-spool.js";
import { AppStore } from "./apps/app-store.js";
import { SystemMessageFeed } from "./push/live-feed.js";
import { AgendaStatusSource, PushStatusSource } from "./push/status.js";
import { ApnsDeviceStore } from "./push/apns-devices.js";
import { PhoneActions } from "./phone/phone-actions.js";
import { registerPhoneRoutes } from "./phone/phone-routes.js";
import { ShareInbox } from "./phone/share-inbox.js";
import { buildActivityContent, LiveActivityStore } from "./push/live-activities.js";
import { workItems, workSources } from "./push/work-glance.js";
import { PushSubscriptionStore } from "./push/subscriptions.js";
import { loadVapidConfig } from "./push/vapid.js";
import { AgentsStatusSource } from "./tasks/agents-status.js";
import { registerExternalProductRoutes } from "./tasks/external-routes.js";
import { registerTaskRoutes } from "./tasks/task-routes.js";
import { registerBrowserRoutes } from "./browser/browser-routes.js";
import { LoginStore } from "./browser/login-store.js";
import { TaskService, type TaskOutcome } from "./tasks/task-service.js";
import { TaskStore } from "./tasks/task-store.js";
import { WorkLayout } from "./tasks/workspace.js";
import { allTools } from "./tools/index.js";
import type { ToolServices } from "./tools/types.js";
import { OpenAiCompatibleStt } from "./voice/openai-stt.js";
import { EngineTextToSpeech } from "./voice/engine-tts.js";
import { createVoiceServices } from "./voice/providers.js";
import { Outbox } from "./worker/outbox.js";
import type { TaskActionOutcome } from "./ws/client-connection.js";

const PUBLICATION_SYNC_MS = 5_000;
const OPS_RELAY_MS = 1_000;
const BUILD_REPOS_MS = 1_000;
const APP_SYNC_MS = 3_000;

function cardOutcome(service: TaskService, outcome: TaskOutcome): TaskActionOutcome {
  return outcome.ok ? { ok: true, card: service.card(outcome.task), message: outcome.message } : { ok: false, message: outcome.message };
}

const config = loadConfig();
const logger = createLogger(config.logLevel);
const db = openMigratedDatabase(config.dbPath);
const assistantDir = process.env.ASSISTANT_DIR ? resolve(process.env.ASSISTANT_DIR) : defaultAssistantDir();
const assistantContext = () =>
  loadAssistantContext({
    instructionsPath: resolve(assistantDir, "CLAUDE.md"),
    privateProfilePath: resolve(config.dataDir, "memory", "loren.md"),
    exampleProfilePath: resolve(assistantDir, "loren.example.md"),
    allowExampleProfile: config.env !== "production",
    ownerDisplayName: config.ownerDisplayName,
    timezone: config.timezone,
  });

const tokenCipher = TokenCipher.fromEnv(process.env);
const azureLink = AzureLink.create(join(config.dataDir, "azure-devops.key"), tokenCipher, process.env);
const gmail = createGmailIntegration({
  db,
  env: process.env,
  cipher: tokenCipher,
  publicOrigin: config.publicOrigin,
  timezone: config.timezone,
});

const CALENDAR_SYNC_MS = 60_000;
if (gmail.calendar) {
  const calendarSync = new GoogleCalendarSync({ db, ...gmail.calendar, timezone: config.timezone, log: logger });
  setInterval(() => void calendarSync.runOnce(new Date()), CALENDAR_SYNC_MS).unref();
}

const whatsapp = new WhatsAppStatusSource(db, config.timezone, tokenCipher ? new PairingStore(db, tokenCipher) : undefined);
const workspaceGithubToken = config.tasks ? join(config.tasks.workDir, "workspace-shared", "github-token") : undefined;
const shareGithubToken = () => {
  if (!workspaceGithubToken) return;
  try {
    shareToken(workspaceGithubToken, connections.accounts?.token("github"));
  } catch (error) {
    logger.warn({ reason: error instanceof Error ? error.message : "unknown" }, "could not share the GitHub token with the workspace");
  }
};
const connections = createConnections({ db, env: process.env, cipher: tokenCipher, publicOrigin: config.publicOrigin, gmailAccounts: gmail.accounts, whatsapp, onGithubChange: shareGithubToken });
const productProviders = createProductProviders(connections.accounts);
shareGithubToken();
const youtube = new YoutubeService({ apiKey: process.env.YOUTUBE_API_KEY });
const transfers = new TransferStore(db);
const transfersDir = join(config.dataDir, "transfers");
const transferPreviews = new TransferPreviews(transfersDir, defaultExec);
const attachments = new AttachmentStore(db, join(config.dataDir, "attachments"));
const mediaConverter = new MediaConverter({ timeoutMs: 2 * 3_600_000, exec: defaultExec });
const transferGallery = new TransferGallery(transfersDir, mediaConverter, defaultExec);
const transferSender = new TransferSender({
  db,
  store: transfers,
  attachments,
  dir: transfersDir,
  publicOrigin: config.publicOrigin,
  compress: (input, targetBytes, dir) => mediaConverter.compress(input, targetBytes, dir, AbortSignal.timeout(30 * 60_000)),
  ...(gmail.service ? { gmail: gmail.service } : {}),
});
const ytdlp = process.env.YTDLP_BIN;
const ytdlpUpdater = ytdlp ? new YtDlpUpdater({ dir: join(config.dataDir, "yt-dlp-builds"), bundled: ytdlp }) : undefined;
const downloader =
  ytdlp && existsSync(ytdlp)
    ? new MediaDownloader({
        bin: ytdlp,
        cacheDir: join(config.dataDir, "yt-dlp-cache"),
        maxBytes: 8 * 1024 ** 3,
        timeoutMs: 2 * 3_600_000,
        ...(process.env.YTDLP_YOUTUBE_PROXY ? { youtubeProxy: process.env.YTDLP_YOUTUBE_PROXY } : {}),
        ...(process.env.YTDLP_WARP_CONTROL ? { heal: warpHealer(process.env.YTDLP_WARP_CONTROL) } : {}),
        freshBin: () => ytdlpUpdater?.freshBin() ?? Promise.resolve(undefined),
        ...(process.env.YTDLP_COOKIES_FILE ? { cookiesFile: process.env.YTDLP_COOKIES_FILE } : {}),
      })
    : undefined;
const beelup = new BeelupSource();
const media =
  downloader
    ? new MediaQueue({
        db,
        store: transfers,
        dir: transfersDir,
        freeBytes: () => readDiskUsage(config.dataDir).freeBytes,
        converter: mediaConverter,
        beelup,
        send: (transfer, request) => transferSender.send(transfer, request, new Date()),
        toDrive: (transfer, spec) => void driveUploads?.enqueue({ account: "personal", transferId: transfer.id, ...spec }),
        discard: (transfer) => {
          transfers.markDeleted(transfer.id, new Date());
          rmSync(join(transfersDir, transfer.uploadId), { force: true });
          transferPreviews.remove(transfer.uploadId);
        },
        downloader,
      })
    : undefined;

const mediaChoices = media ? new MediaChoices(db, media) : undefined;
const driveUploads = gmail.drive ? new DriveUploads({ db, client: gmail.drive.client, store: transfers, transfersDir, dir: join(config.dataDir, "drive-uploads") }) : undefined;

const phoneActions = new PhoneActions(db);
const invoicing = createInvoicing(config.arca, db, config.timezone);
const invoices = "service" in invoicing ? invoicing.service : undefined;
if ("missing" in invoicing) logger.info({ missing: invoicing.missing }, "ARCA invoicing not configured");
else logger.info({ environment: invoicing.service.environment }, "ARCA invoicing ready");

const services: ToolServices = {
  db,
  timezone: config.timezone,
  phone: phoneActions,
  invoicing,
  backupRetentionDays: Number(process.env.BACKUP_RETENTION_DAYS ?? 30),
  answeringChats: new Set<string>(),
  statusSources: [gmail.statusSource, whatsapp, youtube, connections.statusSource, ...(gmail.driveStatus ? [gmail.driveStatus] : []), ...(gmail.calendarStatus ? [gmail.calendarStatus] : [])],
  drive: gmail.drive ? { ...gmail.drive, ...(driveUploads ? { uploads: driveUploads } : {}) } : undefined,
  gmail: gmail.service,
  youtube,
  transfers: { store: transfers, dir: transfersDir, publicOrigin: config.publicOrigin, sender: transferSender, beelup, ...(media ? { media, choices: mediaChoices } : {}) },
  web: {
    reader: new WebReader(),
    fetchFile: (url, options) => safeFetch(url, options),
    market: new MarketShelf(),
    beelup,
    ...(downloader
      ? {
          videoInfo: async (url, site, language, signal) => {
            const parent = join(config.dataDir, "web-tmp");
            mkdirSync(parent, { recursive: true });
            const dir = mkdtempSync(join(parent, "video-"));
            try {
              return await downloader.info(url, site, dir, language, signal);
            } finally {
              rmSync(dir, { recursive: true, force: true });
            }
          },
        }
      : {}),
  },
};

const workDb = config.tasks ? openMigratedDatabase(join(config.tasks.workDir, "work.db"), workMigrations) : undefined;
const productResources = workDb && tokenCipher && connections.accounts ? new ProductResources({ db: workDb, providers: productProviders, vercel: connections.vercel, accounts: connections.accounts, cipher: tokenCipher }) : undefined;
const workLayout = config.tasks ? new WorkLayout(config.tasks.workDir) : undefined;
const repoProjects = workLayout && connections.github && connections.accounts ? new RepoProjects({ github: connections.github, accounts: connections.accounts, projectsDir: workLayout.projectsDir }) : undefined;
const designReviews = new DesignReviewQueue(db, join(config.dataDir, "design", "reviews"));
const productAccess = productResources ? new ProductAccess(productResources) : undefined;
const tasks =
  config.tasks && workDb && workLayout
    ? new TaskService(
        new TaskStore(workDb),
        workLayout,
        { defaultBudgetUsd: config.tasks.defaultBudgetUsd, maxAttachmentBytes: config.tasks.maxAttachmentBytes },
        config.tasks.publish ? new PublicationSpool(config.tasks.publish.dir, config.tasks.publish.signingKey) : undefined,
        connections.github && connections.accounts
          ? new ProjectShipper({ github: connections.github, vercel: connections.vercel, accounts: connections.accounts, layout: workLayout, projectsDomain: connections.projectsDomain, ...(productResources ? { resources: productResources } : {}), ...(repoProjects ? { projects: repoProjects } : {}) })
          : undefined,
        designReviews,
        productAccess,
      )
    : undefined;
if (tasks && config.tasks?.publish) setInterval(() => tasks.syncPublications(new Date()), PUBLICATION_SYNC_MS).unref();
if (config.tasks && connections.accounts) {
  const dir = join(config.tasks.workDir, "account-api");
  const accounts = connections.accounts;
  let answering = false;
  setInterval(() => {
    if (answering) return;
    answering = true;
    answerAccountRequests(dir, { token: (service) => accounts.token(service), vercelTeam: () => accounts.get("vercel")?.detail ?? undefined })
      .catch((error: unknown) => logger.warn({ err: error instanceof Error ? error.message : "unknown" }, "account calls failed"))
      .finally(() => (answering = false));
  }, OPS_RELAY_MS).unref();
}
if (config.tasks?.publish) {
  const { workDir, publish } = config.tasks;
  setInterval(() => {
    try {
      relayOps(join(workDir, "ops"), publish.dir);
    } catch (error) {
      logger.warn({ err: error instanceof Error ? error.message : "unknown" }, "server operations relay failed");
    }
  }, OPS_RELAY_MS).unref();
}
if (tasks) {
  tasks.recoverShipments(new Date());
  setInterval(() => {
    tasks.autoPublish(new Date());
    tasks.auditPreviews(new Date());
  }, PUBLICATION_SYNC_MS).unref();
}
services.tasks = tasks;
const buildRepos = repoProjects ? buildRepoSource(repoProjects) : undefined;
const buildChat = workDb ? new BuildChatService(new BuildChatStore(workDb), new TaskStore(workDb), undefined, buildRepos) : undefined;
const buildWatch = buildChat ? new BuildWatch(() => buildChat.version()) : undefined;
if (buildChat) {
  const prepareRepos = () => void buildChat.prepareRepos().catch((error: unknown) => logger.warn({ err: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "Construir repositories could not be prepared"));
  setInterval(prepareRepos, BUILD_REPOS_MS).unref();
}
if (workDb && buildChat && config.tasks?.publish && config.env === "production") {
  const recover = iosRecovery(join(config.dataDir, "ios-recovery"), () => connections.accounts?.token("github"), (message) => {
    if (buildChat.busy()) return false;
    return buildChat.postNotice(message);
  }, fetch, () => connections.accounts?.get("github")?.connectedAt ?? "");
  const checkIos = () => void recover(new Date()).catch(() => logger.warn("iOS recovery check failed"));
  checkIos();
  setInterval(checkIos, 15 * 60_000).unref();
  const release = testflightRelease(join(config.dataDir, "ios-testflight"), () => connections.accounts?.token("github"));
  const sendToTestflight = () =>
    void release()
      .then((sent) => {
        if (sent && sent.status < 300) logger.info({ build: sent.build }, "iOS build sent to TestFlight signing");
        else if (sent) logger.warn({ build: sent.build, status: sent.status }, "GitHub refused to start the TestFlight signing");
      })
      .catch(() => logger.warn("TestFlight release check failed"));
  sendToTestflight();
  setInterval(sendToTestflight, 5 * 60_000).unref();
  const iosRelease = new IosRelease(join(config.dataDir, "ios-release.json"), azureLink.client, () => connections.accounts?.token("github"));
  services.iosRelease = iosRelease;
  const watchAzure = () =>
    void iosRelease
      .auto()
      .then((asked) => asked && logger.info({ run: asked.id }, "iOS build sent to Azure Pipelines"))
      .then(() => iosRelease.rescue(Date.now(), (message) => !buildChat.busy() && buildChat.postNotice(message)))
      .then(() => iosRelease.rescueAzure(Date.now(), (message) => !buildChat.busy() && buildChat.postNotice(message)))
      .then(() => iosRelease.pollPending(Date.now(), (message) => !buildChat.busy() && buildChat.postNotice(message)))
      .then(() => iosRelease.notifyReady((message) => !buildChat.busy() && buildChat.postNotice(message)))
      .catch(() => logger.warn("Azure Pipelines check failed"));
  watchAzure();
  setInterval(watchAzure, 5 * 60_000).unref();
}
if (repoProjects) services.repoProjects = repoProjects;
services.attachments = attachments;
if (tasks) services.statusSources.push(new AgentsStatusSource(tasks));

const vapid = loadVapidConfig();
const pushSubscriptions = new PushSubscriptionStore(db);
const apnsDevices = new ApnsDeviceStore(db);
const liveActivities = new LiveActivityStore(db);
const work = workSources(db, workDb);
services.statusSources.push(new PushStatusSource(db, vapid), new AgendaStatusSource(db, config.timezone));

const spendStore = new SpendStore(join(config.dataDir, SPEND_FILE), config.timezone);
const recordings = new RecordingVault(join(config.dataDir, "recordings"), () => new Date(), (error) => logger.warn({ err: error instanceof Error ? error.message : "unknown" }, "could not keep a recording"));
const voice = createVoiceServices(process.env, {
  allowFixtures: config.env !== "production",
  recordings,
  ackDir: join(config.dataDir, "voice", "acks"),
  onSttAudio: (provider, seconds) => provider === "groq" && spendStore.recordGroqAudio(seconds),
});
const acks = voice.tts instanceof EngineTextToSpeech ? voice.tts.acks : undefined;
if (voice.stt instanceof OpenAiCompatibleStt) {
  const stt = voice.stt;
  const recover = async () => {
    try {
      recordings.purge();
      await recoverRecordings({ vault: recordings, transcribe: (file) => stt.transcribeFile(file), outbox: new Outbox(db), timezone: config.timezone, log: logger });
    } catch (error) {
      logger.warn({ err: error instanceof Error ? error.message : "unknown" }, "could not recover the saved recordings");
    }
  };
  setTimeout(() => void recover(), 30_000).unref();
  setInterval(() => void recover(), 3 * 60_000).unref();
  const refreshNames = () => {
    try {
      const rows = db.prepare("SELECT name FROM wa_chats WHERE is_group = 0 AND name IS NOT NULL ORDER BY updated_at DESC LIMIT 40").all() as { name: string }[];
      stt.setNames(rows.map((row) => row.name.split(/\s+/)[0] ?? ""));
    } catch (error) {
      logger.warn({ err: error instanceof Error ? error.message : "unknown" }, "could not read names for transcription");
    }
  };
  refreshNames();
  setInterval(refreshNames, 6 * 3_600_000).unref();
}
if (acks) {
  setTimeout(() => {
    acks.warm().catch((error: unknown) => logger.warn({ err: error instanceof Error ? error.message : "unknown" }, "spoken acknowledgments could not be prepared"));
  }, 5_000).unref();
}
const externalTts = voice.tts.provider === "elevenlabs";
const textOnlySources = new Set(
  (process.env.VOICE_TEXT_ONLY_SOURCES ?? (externalTts ? "gmail_search,gmail_get_thread" : ""))
    .split(",")
    .map((source) => source.trim())
    .filter(Boolean),
);
for (const warning of voice.warnings) logger.warn(warning);

const toolRegistry = new TurnToolRegistry();
const store = new ConversationStore(db);
const planUsage = new AccountPlanUsage(config.dataDir, config.claude.allowOverage);
mkdirSync(config.claude.accountsDir, { recursive: true, mode: 0o700 });
const claudeAccounts = new ClaudeAccounts({
  listPath: join(config.dataDir, "claude-accounts.json"),
  ...(config.tasks ? { mirrorPath: join(config.tasks.workDir, "claude-accounts.json") } : {}),
  statePath: join(config.tasks?.workDir ?? config.dataDir, "claude-account-state.json"),
  root: config.claude.accountsDir,
});
const claudeRuntime: ModelRuntime =
  config.runtime === "scripted"
    ? new ScriptedRuntime()
    : new ClaudeAgentRuntime({
        workspaceDir: config.claude.workspaceDir,
        timezone: config.timezone,
        model: config.claude.model,
        summaryModel: config.claude.summaryModel,
        effort: (process.env.CLAUDE_EFFORT as Effort | undefined) ?? "low",
        maxTurns: config.claude.maxTurns,
        allowOverage: config.claude.allowOverage,
        configDir: config.claude.configDir,
        oauthToken: config.claude.oauthToken,
        usageConfigDir: config.claude.usageConfigDir,
        accounts: claudeAccounts,
        onDeniedTool: (name) => logger.warn({ tool: name }, "chat tool denied"),
        systemPrompt: () => assistantContext().prompt,
        toolsetFor: (turnId) => toolRegistry.require(turnId),
        onRateLimit: (info, account) => planUsage.for(account).observe(info),
      });
const codexBinary = process.env.CODEX_BINARY ?? "codex";
const codexCwd = join(config.dataDir, "codex-chat");
const antigravityBinary = process.env.ANTIGRAVITY_BINARY ?? "agy";
const antigravityCwd = join(config.dataDir, "antigravity-chat");
const antigravityInstalled = spawnSync(antigravityBinary, ["--version"], { env: safeAntigravityEnv(), timeout: 3_000 }).status === 0;
const providerSettings = new ProviderSettingsStore(join(config.dataDir, "ai-providers.json"), config.tasks ? join(config.tasks.workDir, "ai-providers.json") : undefined);
const providerState = new ProviderStateStore(join(config.dataDir, "ai-provider-state.json"));
const codexRuntime = new CodexRuntime({ binary: codexBinary, cwd: codexCwd, ...(process.env.CODEX_MODEL ? { model: process.env.CODEX_MODEL } : {}), ...(process.env.CODEX_FAST_MODEL ? { fastModel: process.env.CODEX_FAST_MODEL } : {}), webSearch: true, systemPrompt: () => assistantContext().prompt, toolsetFor: (turnId) => toolRegistry.require(turnId) });
const antigravityAccount = new AntigravityAccountMonitor(antigravityBinary);
const antigravityRuntime = antigravityInstalled
  ? new AntigravityRuntime({
      binary: antigravityBinary,
      cwd: antigravityCwd,
      monitor: antigravityAccount,
      family: () => providerSettings.get().antigravityFamily,
      webSearch: true,
      systemPrompt: () => assistantContext().prompt,
      toolsetFor: (turnId) => toolRegistry.require(turnId),
    })
  : undefined;
const providerRouter = new ProviderRouter(
  { claude: claudeRuntime, codex: codexRuntime, ...(antigravityRuntime ? { antigravity: antigravityRuntime } : {}) },
  (conversationId, turnId) => store.seedContext(conversationId, config.ownerDisplayName, turnId),
  providerSettings.get(),
  Date.now,
  providerState.read(),
  (state) => providerState.save(state),
  (turnId) => providerCheckpoint(db, turnId),
);
const codexAccount = new CodexAccountMonitor(codexBinary, codexCwd);
const claudeBinary = config.runtime === "claude" ? bundledClaudeBinary() : undefined;
if (config.runtime === "claude" && !claudeBinary) logger.warn("the Claude Code binary was not found: Claude accounts cannot be linked");
const claudeLinker = claudeBinary
  ? new ClaudeAccountLinker({ binary: claudeBinary, root: config.claude.accountsDir, env: (configDir) => buildRuntimeEnv(process.env, { timezone: config.timezone, configDir, planUsage: true }) })
  : undefined;
if (claudeLinker && config.claude.usageConfigDir) {
  claudeLinker
    .status(config.claude.usageConfigDir)
    .then((status) => status.loggedIn && claudeAccounts.describe(ORIGINAL_ACCOUNT, { email: status.email, plan: status.plan, org: status.org }))
    .catch(() => undefined);
}
const mainRuntime: ModelRuntime = config.runtime === "scripted" ? claudeRuntime : providerRouter;
const fastLane = loadFastLaneConfig(process.env);
const fastLaneSetting = fastLane.available ? new FastLaneSetting(join(config.dataDir, "voice-fast-lane.json"), fastLane.defaultOn) : undefined;
const runtime: ModelRuntime = fastLane.available
  ? new FastLaneRuntime({
      inner: mainRuntime,
      apiKey: fastLane.apiKey,
      model: fastLane.model,
      ownerName: config.ownerDisplayName,
      timezone: config.timezone,
      context: fastLaneContext(db, store, config.ownerDisplayName),
      enabled: () => fastLaneSetting?.enabled ?? false,
      log: (event) => logger.info(event, "fast lane"),
    })
  : mainRuntime;

const pageStore = new PageStore(db);
const pages = config.pages
  ? new PageService({ store: pageStore, attachments, runtime, outbox: new Outbox(db), baseUrl: config.pages.baseUrl, model: config.pages.model, log: logger })
  : undefined;
services.pages = pages;
if (workDb && config.tasks?.publish && config.pages) {
  const apps = new AppService({
    store: new AppStore(workDb),
    spool: new AppSpool(join(config.tasks.publish.dir, "apps"), config.tasks.publish.signingKey),
    workDir: config.tasks.workDir,
    baseUrl: config.pages.baseUrl,
    outbox: new Outbox(db),
    attachments,
    transfers: { store: transfers, dir: transfersDir },
    maxActive: Number(process.env.APPS_MAX_ACTIVE ?? 4),
    log: logger,
  });
  services.apps = apps;
  setInterval(() => void apps.sync(new Date()).catch((error: unknown) => logger.warn({ err: String(error).slice(0, 200) }, "app sync failed")), APP_SYNC_MS).unref();
}
const fileLinks = new FileLinks(db);
services.fileLinks = fileLinks;
services.filesBaseUrl = config.pages?.baseUrl;
try {
  retireGuidePages(pageStore);
} catch (error) {
  logger.warn({ err: String(error).slice(0, 200) }, "extension guide pages were not retired");
}
const publications = config.pages
  ? new Publications({ baseUrl: config.pages.baseUrl, pages: pageStore, ...(services.apps ? { apps: services.apps } : {}), ...(workDb && config.tasks ? { tasks: new TaskStore(workDb) } : {}), files: transfers, fileLinks, outbox: new Outbox(db) })
  : undefined;
if (publications) {
  setInterval(() => {
    try {
      publications.sweep(new Date());
    } catch (error) {
      logger.warn({ err: String(error).slice(0, 200) }, "publication sweep failed");
    }
  }, 15 * 60_000).unref();
}
const videos = new VideoStore(db);
const videosDir = join(config.dataDir, "videos");
services.videos = videos;
const studio = new StudioStore(db);
services.studio = studio;
const edits = new EditStore(db);
services.edits = edits;
services.designReviews = designReviews;
services.designIdentities = new DesignIdentityStore(db);
/** Set once the orchestrator exists: a turn of the main chat that carries on when background work ends. */
const followUpTurn: { start?: (text: string) => Promise<void> } = {};
{
  const whatsappOutbox = new WhatsAppOutbox(db);
  services.images = new ImageService({
    codex: new CodexImages(codexBinary, codexCwd),
    ...(process.env.OPENAI_API_KEY ? { apiKey: process.env.OPENAI_API_KEY } : {}),
    attachments,
    transfers: { store: transfers, dir: transfersDir },
    outbox: new Outbox(db),
    sendWhatsApp: ({ jid, text, attachmentId }) => whatsappOutbox.enqueue({ id: randomUUID(), chatJid: jid, text, attachmentId }, new Date()),
    makeSticker: (file, spec) => stickerFromPicture(file, spec, defaultExec),
    followUp: ({ text }) => void followUpTurn.start?.(text),
    log: logger,
    ...(process.env.IMAGE_MODEL ? { model: process.env.IMAGE_MODEL } : {}),
  });
}
if (process.env.CUTPRO_API_KEY) {
  const whatsappOutbox = new WhatsAppOutbox(db);
  services.aiVideos = new AiVideoService({
    apiKey: process.env.CUTPRO_API_KEY,
    attachments,
    transfers: { store: transfers, dir: transfersDir },
    outbox: new Outbox(db),
    sendWhatsApp: ({ jid, text, attachmentId }) => whatsappOutbox.enqueue({ id: randomUUID(), chatJid: jid, text, attachmentId }, new Date()),
    log: logger,
  });
}
services.ownerName = config.ownerDisplayName;
const dropOvanteImages = () => {
  try {
    const removed = attachments.removeOlderThan(UPLOAD_PREFIX, new Date(Date.now() - UPLOAD_KEEP_DAYS * 86_400_000));
    if (removed > 0) logger.info({ removed }, "old Ovante images removed");
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : "unknown" }, "could not remove old Ovante images");
  }
};
dropOvanteImages();
setInterval(dropOvanteImages, 6 * 3_600_000).unref();
const videoSendsInFlight = new Set<string>();
setInterval(() => {
  sendRequestedVideos(services, videoSendsInFlight, new Date()).catch((error: unknown) => logger.warn({ err: error instanceof Error ? error.message : "unknown" }, "video auto-send failed"));
}, 5000).unref();
if (media && runtime.complete) {
  const complete = runtime.complete.bind(runtime);
  const stt = voice.stt instanceof OpenAiCompatibleStt ? voice.stt : undefined;
  media.useFinder(
    new MomentFinder({
      complete,
      exec: defaultExec,
      model: config.claude.model,
      ...(stt ? { transcribe: (audio, signal) => stt.transcribeSegments(audio, signal) } : {}),
    }),
  );
}
/** Whether each provider's own usage report lets it take ordinary work now. */
const hasQuota: Record<ProviderId, () => Promise<boolean>> = {
  claude: async () => {
    const account = claudeAccounts.pick();
    if (!account) return false;
    const observed = planUsage.for(account.id).read();
    return observed?.allowed !== false || observed.stale === true;
  },
  codex: async () => {
    const account = await codexAccount.read().catch(() => undefined);
    return account?.ordinaryUsageAllowed === true || (account?.credits as { hasCredits?: boolean } | undefined)?.hasCredits === true;
  },
  antigravity: async () => {
    const account = await antigravityAccount.read().catch(() => undefined);
    if (!account?.connected) return false;
    const family = providerSettings.get().antigravityFamily;
    const pools = family === "gemini" ? (["gemini"] as const) : family === "claude" ? (["claude"] as const) : (["gemini", "claude"] as const);
    return pools.some((pool) => account.pools?.[pool]?.available !== false);
  },
};
/** Set once the orchestrator exists: the owner's @jarvis in WhatsApp runs as a turn of the main chat. */
const ownerMention: { turn?: (request: MentionRequest) => Promise<string | undefined> } = {};
const watcher = new WhatsAppWatcher({
  db,
  ownerName: config.ownerDisplayName,
  ownerTurn: (request) => ownerMention.turn?.(request) ?? Promise.resolve(undefined),
  outOfQuota: async () => {
    const available = providerRouter.snapshot().providers.filter((provider) => provider.available);
    for (const provider of available) if (await hasQuota[provider.id]()) return false;
    return true;
  },
  replyLimit: { replies: Number(process.env.WHATSAPP_REPLY_LIMIT ?? 5), minutes: Number(process.env.WHATSAPP_REPLY_WINDOW_MINUTES ?? 30) },
  attachments,
  memories: new MemoryStore(db),
  calendar: new CalendarStore(db),
  timezone: config.timezone,
  speak: (text) => (services.voiceNotes ? services.voiceNotes.make(text) : Promise.reject(new Error("no voice"))),
  ...(runtime.complete && process.env.WHATSAPP_AUTO_REPLY !== "off"
    ? { reply: sarcasticReplier({ complete: runtime.complete.bind(runtime), model: config.claude.model, ownerName: config.ownerDisplayName }) }
    : {}),
});
const watchWhatsApp = () => {
  watcher.tick().catch((error: unknown) => logger.warn({ err: error instanceof Error ? error.message : "unknown" }, "whatsapp watch failed"));
};
watchWhatsApp();
setInterval(watchWhatsApp, 4000).unref();
const bridgeMonitor = new BridgeMonitor(db);
setInterval(() => bridgeMonitor.check(), 60_000).unref();
/** The welcome sounds more robotic than calls, like the suit's JARVIS. */
const WELCOME_ROBOTIC_INTENSITY = 0.6;
const voiceNarrator = narratorFromEnv(process.env, join(config.dataDir, "voice-notes", "cache"), process.env.ELEVENLABS_NOTE_MODEL);
const welcomeNarrator = narratorFromEnv({ ...process.env, VOICE_ROBOTIC_INTENSITY: String(WELCOME_ROBOTIC_INTENSITY) }, join(config.dataDir, "welcome", "voice"));
const welcome = new Welcome({ dir: join(config.dataDir, "welcome"), ownerName: config.ownerDisplayName, exec: defaultExec, ...(welcomeNarrator ? { narrator: welcomeNarrator } : {}) });
if (voiceNarrator) services.voiceNotes = new VoiceNoteMaker(voiceNarrator, defaultExec);
if (runtime.complete) {
  services.chatStudies = new ChatStudies({
    db,
    runtime,
    outbox: new Outbox(db),
    ownerName: config.ownerDisplayName,
    timezone: config.timezone,
    model: config.claude.summaryModel,
    log: logger,
    onAnswered: (studies) => void followUpTurn.start?.(studyFollowUpPrompt(studies)),
  });
  services.chatStudies.resume();
}
services.analyzeFile = (file) => analyzeFile(file, { stt: voice.stt instanceof OpenAiCompatibleStt ? voice.stt : undefined });
if (tokenCipher) services.whatsappFiles = new WhatsAppFiles(db, tokenCipher, attachments, baileysDownload);
setInterval(() => fileLinks.purgeExpired(new Date()), 6 * 3_600_000).unref();
const sharedFile = (token: string) => {
  const attachmentId = fileLinks.resolve(token, new Date());
  const stored = attachmentId ? attachments.read(attachmentId) : undefined;
  return stored ? { name: stored.attachment.name, mediaType: stored.attachment.mediaType, data: stored.data } : undefined;
};
const pagesServer = pages && config.pages ? buildPagesServer(pages, { trustProxy: config.env === "production", ownerOrigin: config.publicOrigin, sharedFile }) : undefined;

const hub = new ConversationHub();
const pendingTurns = new PendingTurnStore(db);
const systemMessageFeed = new SystemMessageFeed(db, hub, logger, undefined, (conversationId, items) => orchestrator.noteSystemMessages(conversationId, items));

const orchestrator = new ConversationOrchestrator({
  store,
  hub,
  runtime,
  toolRegistry,
  pendingTurns,
  services,
  tools: allTools,
  builtinTools,
  ownerName: config.ownerDisplayName,
  sessionMaxTurns: config.claude.sessionMaxTurns,
  sessionMaxContextTokens: config.claude.sessionMaxContextTokens,
  sessionIdleMs: config.claude.sessionIdleMs,
  textOnlySources,
  log: logger,
  ...(Number(process.env.VOICE_ACK_AFTER_MS) > 0 ? { acknowledgeAfterMs: Number(process.env.VOICE_ACK_AFTER_MS) } : {}),
  ...(Number(process.env.VOICE_TOOL_ACK_AFTER_MS) > 0 ? { toolAcknowledgeAfterMs: Number(process.env.VOICE_TOOL_ACK_AFTER_MS) } : {}),
});
async function untilIdle(conversationId: string): Promise<void> {
  const deadline = Date.now() + 15 * 60_000;
  while (orchestrator.runningTurn(conversationId) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10_000));
}
followUpTurn.start = async (text) => {
  try {
    const conversation = store.resolveOrCreate();
    await untilIdle(conversation.id);
    await orchestrator.startTurn({ conversationId: conversation.id, turnId: randomUUID(), text, inputMode: "text", replyMode: "text", inputEndedAt: performance.now() });
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "follow-up turn failed");
  }
};
const shares = new ShareInbox({
  db,
  transfers,
  transfersDir,
  attachments,
  conversations: store,
  ...(media ? { media } : {}),
  startTurn: async (conversationId, turnId, turn) => {
    await untilIdle(conversationId);
    await orchestrator.startTurn({ conversationId, turnId, ...turn, thirdParty: true, inputMode: "text", replyMode: "text", inputEndedAt: performance.now() });
  },
  show: (conversationId, items) => hub.emit(conversationId, { type: "history", conversationId, items, hasMore: false }),
  note: (conversationId, note) => orchestrator.addNote(conversationId, note),
  log: logger,
});
ownerMention.turn = async (request) => {
  const conversation = store.forChannel("whatsapp");
  const turnId = randomUUID();
  const note = (answer: string | undefined) => orchestrator.addNote(store.resolveOrCreate().id, whatsappCallNote(request, answer));
  services.answeringChats?.add(request.chatId);
  try {
    await orchestrator.startTurn({ conversationId: conversation.id, turnId, text: ownerMentionPrompt(request), authenticatedText: request.mention.text, whatsappPageContext: request.pageContext, inputMode: "text", replyMode: "text", inputEndedAt: performance.now(), delivery: { kind: "whatsapp", chatJid: request.chatId } });
  } catch (error) {
    note(undefined);
    throw error;
  } finally {
    services.answeringChats?.delete(request.chatId);
  }
  if (pendingTurns.status(turnId) === "queued") {
    const answer = "Los motores de JARVIS están sin capacidad. Guardé tu pedido y te responderé automáticamente cuando vuelvan.";
    note(answer);
    return answer;
  }
  if (pendingTurns.status(turnId) === "blocked") {
    const answer = "Guardé tu pedido, pero una acción quedó sin resultado verificable. No la repetiré automáticamente.";
    note(answer);
    return answer;
  }
  const answer = ownerAnswer(
    store
      .turnMessages(turnId)
      .filter((item) => item.role === "assistant")
      .map((item) => item.text),
  );
  note(answer);
  return answer;
};
const pendingRecovery = new PendingTurnRecovery({ pending: pendingTurns, store, hub, orchestrator, sendWhatsApp: (id, jid, text) => new WhatsAppOutbox(db).enqueue({ id, chatJid: jid, text }, new Date()), log: logger });
setInterval(() => void pendingRecovery.runOnce().catch((error: unknown) => logger.warn({ err: String(error).slice(0, 200) }, "pending AI turn scan failed")), 30_000).unref();
pendingRecovery.resumeInterrupted();
void pendingRecovery.runOnce();
const devices = new DeviceStore(db);

const app = await buildApp({
  config,
  logger,
  db,
  store,
  hub,
  assistantContext,
  registerRoutes: async (instance, helpers) => {
    const cloudflareKey = tokenCipher ? new SpendSecret(join(config.dataDir, "spend-cloudflare.key"), tokenCipher, "spend:cloudflare") : undefined;
    const vultrKey = tokenCipher ? new SpendSecret(join(config.dataDir, "spend-vultr.key"), tokenCipher) : undefined;
    await gmail.registerRoutes(instance, helpers);
    connections.registerRoutes(instance, helpers);
    productProviders.registerRoutes(instance, helpers);
    registerVoiceDiagnosticsRoutes(instance, helpers, db);
    registerFastLaneRoutes(instance, helpers, fastLaneSetting);
    registerAzureRoutes(instance, helpers, azureLink);
    if (buildChat) {
      registerSecretRoutes(instance, helpers, {
        pending: (sessionId, messageId) => buildChat.secretRequest(sessionId, messageId),
        apply: {
          "azure-token": async (value, meta) => {
            const result =
              meta?.organization && meta.project && meta.buildPipeline && meta.signPipeline
                ? await azureLink.connect({ organization: meta.organization, project: meta.project, buildPipeline: meta.buildPipeline, signPipeline: meta.signPipeline, pat: value })
                : await azureLink.setToken(value);
            return result === "invalid_key" ? "invalid" : result;
          },
          "vercel-token": async (value) => {
            if (!connections.accounts) return "not_configured";
            if (value.length < 10 || value.length > 200) return "invalid";
            try {
              const account = await connections.vercel.user(value);
              const teamId = connections.projectsDomain ? await connections.vercel.teamForDomain(value, connections.projectsDomain) : undefined;
              connections.accounts.connect({ provider: "vercel", account, token: value, ...(teamId ? { detail: teamId } : {}) }, new Date());
              return "ok";
            } catch (error) {
              return error instanceof VercelError && error.reason === "unauthorized" ? "invalid" : "unavailable";
            }
          },
          "vultr-key": async (value) => {
            if (!vultrKey) return "not_configured";
            if (value.length < 16 || value.length > 200) return "invalid";
            const reading = await readVultr(value);
            if ("trouble" in reading) return reading.trouble === "key" ? "invalid" : "unavailable";
            vultrKey.set(value);
            return "ok";
          },
          "cloudflare-token": async (value, meta) => {
            if (!cloudflareKey) return "not_configured";
            const accountId = meta?.accountId ?? parseCredentials(cloudflareKey.get())?.accountId;
            if (!accountId) return "not_configured";
            if (!validAccountId(accountId) || value.length < 20 || value.length > 200) return "invalid";
            const reading = await readCloudflare({ accountId, token: value });
            if ("trouble" in reading) return reading.trouble === "unavailable" ? "unavailable" : "invalid";
            cloudflareKey.set(JSON.stringify({ accountId, token: value }));
            return "ok";
          },
        },
        answer: (sessionId, messageId, text) => void buildChat.request(text, undefined, sessionId, messageId),
      });
    }
    const askPlan = claudeRuntime instanceof ClaudeAgentRuntime ? (account: string) => (signal: AbortSignal) => claudeRuntime.planUsage(signal, account) : undefined;
    registerUsageRoutes(instance, helpers, () => {
      const account = claudeAccounts.pick()?.id ?? ORIGINAL_ACCOUNT;
      return { monitor: planUsage.for(account), ...(askPlan ? { ask: askPlan(account) } : {}) };
    });
    registerClaudeAccountRoutes(instance, helpers, {
      accounts: claudeAccounts,
      usage: planUsage,
      ...(askPlan ? { ask: askPlan } : {}),
      ...(claudeLinker ? { linker: claudeLinker } : {}),
      changed: () => providerRouter.clearCooldown("claude"),
    });
    const elevenLabsKey = process.env.ELEVENLABS_API_KEY;
    const cutproKey = process.env.CUTPRO_API_KEY;
    const watchers = {
      backups: async () => {
        const credentials = parseCredentials(cloudflareKey?.get());
        if (!credentials) return undefined;
        const reading = await readCloudflare(credentials);
        if ("trouble" in reading) return { detail: [], warning: reading.trouble === "key" ? "Cloudflare rechazó el token. Conectalo de nuevo." : reading.trouble === "bucket" ? "No encuentro el bucket jarvis-backups en esa cuenta de Cloudflare." : "No pude consultar Cloudflare ahora." };
        const { bytes, objects, estimatedUsd, unreadable } = reading.usage;
        if (bytes === undefined) {
          const why = { permission: "al token le falta el permiso Account Analytics: Read", failed: "Cloudflare no me respondió bien", empty: "el bucket todavía no tiene datos de uso" }[unreadable ?? "failed"];
          return { detail: ["Bucket jarvis-backups conectado"], warning: `No pude leer el tamaño: ${why}.` };
        }
        const gb = bytes / 1024 ** 3;
        return { detail: [`${gb < 0.1 ? "menos de 0,1" : gb.toFixed(1).replace(".", ",")} GB guardados de 10 GB gratis`, ...(objects !== undefined ? [`${objects.toLocaleString("es-AR")} archivos`] : [])], ...(estimatedUsd !== undefined ? { estimatedUsd } : {}) };
      },
      github: async () => {
        const token = connections.accounts?.token("github");
        return token ? githubPlan(token) : undefined;
      },
      vercel: async () => {
        const token = connections.accounts?.token("vercel");
        return token ? vercelPlan(token) : undefined;
      },
      ...(cutproKey ? { cutpro: () => cutproCredits(cutproKey) } : {}),
    };
    registerSpendRoutes(instance, helpers, {
      store: spendStore,
      timezone: config.timezone,
      watchers,
      ...(cloudflareKey ? { cloudflareKey } : {}),
      ...(vultrKey ? { vultrKey } : {}),
      ...(elevenLabsKey ? { elevenLabsPlan: () => readElevenLabsPlan(elevenLabsKey) } : {}),
      ...(process.env.STT_MODEL ? { groqModel: process.env.STT_MODEL } : {}),
    });
    registerAppStatusRoutes(instance, helpers, new AppStatusSource(() => connections.accounts?.token("github"), fetch, Date.now, () => services.iosRelease?.attempts() ?? []));
    registerNotificationSettingsRoutes(instance, helpers, new NotificationSettingsStore(join(config.dataDir, NOTIFICATION_SETTINGS_FILE)), new Outbox(db));
    registerProviderRoutes(instance, helpers, providerRouter, providerSettings, codexAccount, pendingTurns, antigravityAccount, config.tasks ? join(config.tasks.workDir, "ai-agent-provider-state.json") : undefined);
    if (tasks && workLayout && config.tasks) registerTaskRoutes(instance, helpers, tasks, workLayout, config.tasks.maxAttachmentBytes);
    if (config.tasks) registerBrowserRoutes(instance, helpers, new LoginStore(join(config.tasks.workDir, "browser")));
    const taskStore = workDb ? new TaskStore(workDb) : undefined;
    const projectSources = { videos, studio, edits, ...(pages ? { pages } : {}), ...(services.apps ? { apps: services.apps } : {}), ...(taskStore ? { tasks: taskStore } : {}) };
    registerProjectRoutes(instance, helpers, {
      sources: projectSources,
      ...(tasks && taskStore ? { tasks: { service: tasks, store: taskStore } } : {}),
    });
    registerAttachmentRoutes(instance, helpers, attachments, voice.stt instanceof OpenAiCompatibleStt ? voice.stt : undefined);
    registerWelcomeRoutes(instance, helpers, { welcome, transfers, transfersDir });
    const transferRoutes = registerTransferRoutes(instance, helpers, {
      db,
      store: transfers,
      dir: transfersDir,
      publicOrigin: config.publicOrigin,
      ownerName: config.ownerDisplayName,
      freeBytes: () => readDiskUsage(config.dataDir).freeBytes,
      previews: transferPreviews,
      gallery: transferGallery,
      attachments,
      ...(media ? { media } : {}),
      ...(mediaChoices ? { choices: mediaChoices } : {}),
      phoneUploader: (request) => devices.authorize(bearerToken(request), "capture") !== undefined,
    });
    registerPhoneRoutes(instance, helpers, {
      devices,
      transfers,
      shares,
      work: () => workItems(work, new Date()),
      projects: () => projectsView(projectSources, tasks ? tasks.runnerAlive(new Date()) : true),
      ...(buildChat
        ? {
            glance: () => {
              const { state, queued } = buildChat.glance();
              return buildActivityContent(state, queued);
            },
            stopBuild: () => buildChat.stop(),
          }
        : {}),
    });
    media?.resume();
    shares.resume();
    setInterval(() => shares.runOnce(), 5_000).unref();
    driveUploads?.start();
    setInterval(() => {
      transferRoutes.sweep().catch((error: unknown) => logger.warn({ err: error instanceof Error ? error.message : "unknown" }, "transfer sweep failed"));
    }, 15 * 60_000).unref();
    registerVideoRoutes(instance, helpers, videos, attachments, videosDir, (input) => sendVideo(services, input, new Date()));
    registerStudioRoutes(instance, helpers, studio);
    if (process.env.OVANTE_VIDEO_KEY) ensureOvanteLogo(join(config.dataDir, "studio"), attachments, new Date());
    if (process.env.OVANTE_VIDEO_KEY) registerExternalStudioRoutes(instance, studio, attachments, new PronunciationStore(db), process.env.OVANTE_VIDEO_KEY, process.env.ELEVENLABS_API_KEY ? new VoiceCatalog({ apiKey: process.env.ELEVENLABS_API_KEY, model: process.env.STUDIO_VOICE_MODEL || STUDIO_MODEL, languageCode: process.env.VOICE_LANGUAGE || "es", pronunciations: () => new PronunciationStore(db).rulesFor() }, join(config.dataDir, "studio", "voice-samples")) : undefined, join(config.dataDir, "studio", "music"));
    if (process.env.OVANTE_VIDEO_KEY && tasks && repoProjects && config.tasks) registerExternalProductRoutes(instance, tasks, repoProjects, process.env.OVANTE_VIDEO_KEY, productAccess, productResources);
    if (services.apps) registerAppRoutes(instance, helpers, services.apps);
    if (publications) registerPublicationRoutes(instance, helpers, publications);
    registerCalendarRoutes(instance, helpers, new CalendarStore(db), config.timezone);
    if (invoices) registerInvoiceRoutes(instance, helpers, invoices);
    registerContactRoutes(instance, helpers, new ContactStore(db));
    registerLinkPreviewRoutes(instance, helpers, new LinkPreviews());
    registerEditRoutes(instance, helpers, edits, { store: transfers, dir: transfersDir });
    const meetings = new MeetingStore(join(config.dataDir, "meetings"));
    registerExtensionRoutes(instance, helpers, {
      devices,
      meetings,
      ownerName: config.ownerDisplayName,
      publicOrigin: config.publicOrigin,
      ...(process.env.EXTENSION_DIR ? { extensionDir: process.env.EXTENSION_DIR } : {}),
      ...(runtime.complete ? { complete: runtime.complete.bind(runtime) } : {}),
      stt: () => (voice.stt instanceof OpenAiCompatibleStt ? voice.stt : undefined),
      speaker: () => services.voiceNotes,
    });
    setInterval(() => {
      meetings.purgeVideos(new Date());
      meetings.purgeUnfinished(new Date(), 3 * 24 * 3_600_000);
    }, 3_600_000).unref();
    registerDeviceRoutes(instance, helpers, {
      devices,
      connection: {
        store,
        hub,
        orchestrator,
        stt: voice.stt,
        tts: voice.tts,
        ownerName: config.ownerDisplayName,
        followUpWindowMs: config.followUpWindowMs,
        pushPublicKey: null,
        log: logger,
      },
    });
  },
  onPlayerState: youtube.onPlayerState,
  onTaskAction: tasks
    ? (action) => cardOutcome(tasks, tasks.decide(action.taskId, action.action, action.approvalId, new Date()))
    : undefined,
  onInvoiceIssue: invoices
    ? async ({ draftId, hash }) => {
        const outcome = await invoices.issue(draftId, hash, new Date());
        return { issued: !outcome.refused && outcome.card?.status === "authorized", message: outcome.message, ...(outcome.card ? { card: outcome.card } : {}) };
      }
    : undefined,
  refreshCard: (card) => {
    if (card.kind === "task") return tasks?.cardFor(card.taskId) ?? card;
    if (card.kind === "invoice") return invoices?.cardFor(card.draftId) ?? card;
    if (card.kind === "video") return videos.card(card.videoId, card.version) ?? card;
    if (card.kind === "studio") return studio.card(card.studioId, card.version) ?? card;
    if (card.kind === "media_choice" && mediaChoices) {
      const choice = mediaChoices.get(card.choiceId);
      return choice ? mediaChoices.card(choice) : card;
    }
    if (card.kind === "download" && media) return currentDownloadCard(media, transfers, card.jobId, new Date()) ?? card;
    return card;
  },
  testVoice: voice.testVoice,
  calls: new CallLog(db),
  build:
    buildChat && buildWatch
      ? {
          view: (sessionId, legacy) => buildChat.view(sessionId, legacy),
          changes: (sessionId, legacy, rev) => buildChat.changes(sessionId, legacy, rev),
          revision: () => buildChat.revision(),
          watch: (listener) => buildWatch.subscribe(listener),
          request: (text, attachmentIds, sessionId, answerTo) => {
            const files = attachmentIds?.length && config.tasks ? saveBuildFiles(attachments, config.tasks.workDir, attachmentIds) : undefined;
            const lost = attachmentIds?.length && !files ? "\n\n(El dueño intentó mandar archivos pero no llegaron al servidor del constructor: decile que los mande de nuevo.)" : "";
            return buildChat.request(`${text}${lost}`, files, sessionId, answerTo);
          },
          stop: (sessionId) => buildChat.stop(sessionId),
          session: (action) => buildChat.session(action),
          repos: () => buildChat.repos(),
          viewed: (sessionId, previous) => buildChat.viewed(sessionId, previous),
        }
      : undefined,
  stt: voice.stt,
  tts: voice.tts,
  pushPublicKey: vapid?.publicKey ?? null,
  onPushSubscribe: async (subscription, userAgent) => pushSubscriptions.save(subscription, userAgent),
  onDeviceRegister: (device) => apnsDevices.save(device),
  onActivityRegister: ({ activityId, ...activity }) => liveActivities.register({ id: activityId, ...activity }),
  phone: phoneActions,
  orchestrator,
});

const context = assistantContext();
app.log.info({ runtime: runtime.name, profile: context.profileSource, fingerprint: context.fingerprint }, "assistant context loaded");

app.log.info({ stt: voice.stt.provider, tts: voice.tts.provider }, "voice providers loaded");

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  systemMessageFeed.stop();
  await media?.stop();
  await driveUploads?.stop();
  await app.close();
  await pagesServer?.close();
  db.close();
  workDb?.close();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

const LOOP_SAMPLE_MS = 20;
const loopDelay = monitorEventLoopDelay({ resolution: LOOP_SAMPLE_MS });
loopDelay.enable();
setInterval(() => {
  const lagMs = (nanoseconds: number) => Math.max(0, Math.round(nanoseconds / 1e6) - LOOP_SAMPLE_MS);
  logger.info({ lagP50Ms: lagMs(loopDelay.percentile(50)), lagP99Ms: lagMs(loopDelay.percentile(99)), lagMaxMs: lagMs(loopDelay.max), rssMb: Math.round(process.memoryUsage().rss / 1048576) }, "event loop");
  loopDelay.reset();
}, 60_000).unref();

await app.listen({ host: config.host, port: config.port });
if (pagesServer && config.pages) await pagesServer.listen({ host: config.host, port: config.pages.port });
systemMessageFeed.start();
