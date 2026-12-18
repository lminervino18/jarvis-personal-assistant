import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { openMigratedDatabase, workMigrations, type Db } from "./db/database.js";
import { createLogger } from "./logger.js";
import { createApnsSender, type ApnsSender } from "./push/apns.js";
import { LiveActivityStore, LiveActivityUpdater } from "./push/live-activities.js";
import { workItem, workSources } from "./push/work-glance.js";
import { BuildChatService } from "./build-chat/build-chat-service.js";
import { BuildChatStore } from "./build-chat/build-chat-store.js";
import { BuildNotifier } from "./build-chat/build-notifier.js";
import { NOTIFICATION_SETTINGS_FILE, NotificationSettingsStore } from "./push/notification-settings.js";
import { createWebPushSender } from "./push/sender.js";
import { loadWorkerConfig } from "./worker/config.js";
import { OutboxDispatcher } from "./worker/dispatcher.js";
import { countPendingApprovals } from "./push/badge.js";
import { TaskNotifier } from "./tasks/task-notifier.js";
import { TaskStore } from "./tasks/task-store.js";
import { DiskWatch, readDiskUsage } from "./worker/disk-watch.js";
import { ReminderScheduler } from "./worker/scheduler.js";
import { Maintenance } from "./maintenance/maintenance.js";
import { retentionPolicy } from "./maintenance/retention.js";
import { OpsSpool } from "./ops/server-ops.js";

const config = loadWorkerConfig();
const logger = createLogger(config.logLevel);
const db = openMigratedDatabase(config.dbPath);
const scheduler = new ReminderScheduler(db, { graceMs: config.graceMinutes * 60_000 });
const workDb = config.workDbPath ? openMigratedDatabase(config.workDbPath, workMigrations) : undefined;
const taskNotifier = workDb ? new TaskNotifier(db, new TaskStore(workDb)) : undefined;
const buildNotifier = workDb ? new BuildNotifier(db, new BuildChatStore(workDb)) : undefined;
const diskWatch = new DiskWatch(db, () => readDiskUsage(dirname(config.dbPath)));
const policy = retentionPolicy();
const HOST_WAIT_MS = 30 * 60_000;

/** Asks the host, through Construir's operations spool, to trim Docker and the publish spool, and waits for the answer. */
async function hostCleanup(spool: OpsSpool, dryRun: boolean): Promise<string> {
  if (!spool.available()) throw new Error("sin acceso a las operaciones del servidor");
  const request = spool.submit({ id: randomUUID(), action: "limpieza", dryRun, keepGb: policy.buildCacheGb, days: policy.spoolDays }, new Date());
  const deadline = Date.now() + HOST_WAIT_MS;
  while (Date.now() < deadline) {
    const result = spool.result(request.id);
    if (result) {
      if (!result.ok) throw new Error(result.output.slice(0, 300));
      return result.output;
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  throw new Error("el host no contestó en 30 minutos");
}

const maintenance = new Maintenance({
  db,
  ...(workDb ? { workDb } : {}),
  dataDir: dirname(config.dbPath),
  ...(config.workDir ? { workDir: config.workDir } : {}),
  policy,
  timezone: config.timezone,
  disk: () => readDiskUsage(dirname(config.dbPath)),
  ...(config.workDir ? { host: (dryRun: boolean) => hostCleanup(new OpsSpool(join(config.workDir as string, "ops")), dryRun) } : {}),
  log: logger,
});

const notificationSettings = new NotificationSettingsStore(join(dirname(config.dbPath), NOTIFICATION_SETTINGS_FILE));
const apns = config.apns ? createApnsSender(config.apns) : undefined;
const liveActivities = apns && workDb ? buildActivityUpdater(apns, workDb) : undefined;
const dispatcher = new OutboxDispatcher({
  db,
  log: logger,
  sender: config.vapid ? createWebPushSender(config.vapid) : undefined,
  apns,
  pendingApprovals: () => countPendingApprovals(workDb),
  notificationLevels: () => notificationSettings.read(),
});

if (!config.vapid) logger.warn("VAPID keys are not configured; reminders reach the chat only");
if (!config.apns) logger.info("APNs is not configured; the native iPhone app gets no notifications");

let stopping = false;
let timer: NodeJS.Timeout | undefined;
let cycle: Promise<void> = Promise.resolve();

function checkDisk(now: Date): void {
  try {
    const disk = diskWatch.check(now);
    if (disk) logger.warn({ percent: Math.round(disk.ratio * 100) }, "server disk almost full");
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : "unknown" }, "disk check failed");
  }
}

function buildActivityUpdater(apns: ApnsSender, workDb: Db): LiveActivityUpdater {
  const chat = new BuildChatService(new BuildChatStore(workDb), new TaskStore(workDb));
  const work = workSources(db, workDb);
  return new LiveActivityUpdater(
    new LiveActivityStore(db),
    () => chat.glance(),
    apns,
    (ref, now) => workItem(work, ref, now),
  );
}

async function runCycle(): Promise<void> {
  try {
    const now = new Date();
    const result = scheduler.tick(now);
    if (result.fired + result.missed > 0) logger.info(result, "reminders claimed");
    const taskEvents = taskNotifier?.runOnce(now) ?? 0;
    if (taskEvents > 0) logger.info({ taskEvents }, "task notifications queued");
    const buildNotices = buildNotifier?.runOnce(now) ?? 0;
    if (buildNotices > 0) logger.info({ buildNotices }, "Construir notifications queued");
    checkDisk(now);
    maintenance.tick()?.catch((error: unknown) => logger.error({ err: error instanceof Error ? error.message : "unknown" }, "maintenance crashed"));
    await dispatcher.runOnce(now);
    const activities = (await liveActivities?.runOnce(now)) ?? 0;
    if (activities > 0) logger.info({ activities }, "live activities moved");
    writeFileSync(process.env.WORKER_HEARTBEAT_FILE ?? "/tmp/worker-heartbeat", String(Date.now()));
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : "unknown" }, "worker cycle failed");
  }
}

function schedule(): void {
  if (stopping) return;
  timer = setTimeout(() => {
    cycle = runCycle().then(schedule);
  }, config.pollMs);
}

const shutdown = async (signal: string) => {
  logger.info({ signal }, "worker shutting down");
  stopping = true;
  clearTimeout(timer);
  await cycle;
  db.close();
  workDb?.close();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

logger.info({ graceMinutes: config.graceMinutes, pollMs: config.pollMs, nextMaintenance: policy.enabled ? maintenance.nextRun() : "disabled" }, "worker started");
cycle = runCycle().then(schedule);
