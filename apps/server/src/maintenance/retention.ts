import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { finalTaskStatuses } from "@jarvis/contracts";
import type { Db } from "../db/database.js";

const DAY_MS = 86_400_000;

const Policy = z.object({
  /** Workspaces of tasks the owner accepted or cancelled. */
  MAINTENANCE_TASK_DONE_DAYS: z.coerce.number().min(1).max(365).default(3),
  /** Workspaces of failed tasks, kept longer to look at what went wrong. */
  MAINTENANCE_TASK_FAILED_DAYS: z.coerce.number().min(1).max(365).default(7),
  /** Folders of failed or replaced video edit versions. */
  MAINTENANCE_EDIT_VERSION_DAYS: z.coerce.number().min(1).max(365).default(7),
  /** Whole video edits nobody touched in this long: copies, analysis and finished files. */
  MAINTENANCE_EDIT_IDLE_DAYS: z.coerce.number().min(7).max(3650).default(30),
  /** Each text-to-speech cache stays under this size; it saves voice credits and time. */
  MAINTENANCE_TTS_CACHE_MB: z.coerce.number().min(50).max(20_000).default(500),
  /** Answers of server operations already read. */
  MAINTENANCE_OPS_RESULT_DAYS: z.coerce.number().min(1).max(60).default(2),
  /** Docker's build cache kept for fast deploys. */
  MAINTENANCE_BUILD_CACHE_GB: z.coerce.number().min(2).max(100).default(8),
  /** Request and result files of finished publications on the host. */
  MAINTENANCE_SPOOL_DAYS: z.coerce.number().min(7).max(365).default(30),
  /** Local hour the daily run starts, in the server's time zone. */
  MAINTENANCE_HOUR: z.coerce.number().int().min(0).max(23).default(5),
  MAINTENANCE_ENABLED: z.enum(["true", "false"]).default("true"),
});

export type RetentionPolicy = {
  taskDoneDays: number;
  taskFailedDays: number;
  editVersionDays: number;
  editIdleDays: number;
  ttsCacheBytes: number;
  opsResultDays: number;
  buildCacheGb: number;
  spoolDays: number;
  hour: number;
  enabled: boolean;
};

/** The retention of every category, from the environment, with the documented defaults (docs/maintenance.md). */
export function retentionPolicy(env: NodeJS.ProcessEnv = process.env): RetentionPolicy {
  const parsed = Policy.parse(env);
  return {
    taskDoneDays: parsed.MAINTENANCE_TASK_DONE_DAYS,
    taskFailedDays: parsed.MAINTENANCE_TASK_FAILED_DAYS,
    editVersionDays: parsed.MAINTENANCE_EDIT_VERSION_DAYS,
    editIdleDays: parsed.MAINTENANCE_EDIT_IDLE_DAYS,
    ttsCacheBytes: parsed.MAINTENANCE_TTS_CACHE_MB * 1024 * 1024,
    opsResultDays: parsed.MAINTENANCE_OPS_RESULT_DAYS,
    buildCacheGb: parsed.MAINTENANCE_BUILD_CACHE_GB,
    spoolDays: parsed.MAINTENANCE_SPOOL_DAYS,
    hour: parsed.MAINTENANCE_HOUR,
    enabled: parsed.MAINTENANCE_ENABLED === "true",
  };
}

/** Something a rule proposes to delete, with who owns it and why it can go. */
export interface Candidate {
  category: string;
  /** The allowed folder it must be inside. */
  root: string;
  path: string;
  /** The service or feature that made it. */
  owner: string;
  reason: string;
  /** The task, edit or job it belongs to, when there is one. */
  ref?: string;
  /** Asked again right before deleting, so something that came back to life is kept. */
  stillExpired(): boolean;
}

/** A folder the rule could not tie to anything it knows; it is never deleted, only reported. */
export interface Unknown {
  category: string;
  path: string;
}

export interface RuleContext {
  db: Db;
  workDb?: Db;
  dataDir: string;
  workDir?: string;
  policy: RetentionPolicy;
  now: Date;
}

/**
 * One kind of artifact the daily cleanup knows: its folder, its owner and how to tell when an item
 * expired. New kinds of generated files add a rule here instead of a cleanup of their own.
 */
export interface RetentionRule {
  category: string;
  owner: string;
  scan(context: RuleContext): Promise<{ candidates: Candidate[]; unknown: Unknown[] }>;
}

async function folders(path: string): Promise<string[]> {
  try {
    return (await readdir(path, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

const olderThan = (iso: string, days: number, now: Date) => now.getTime() - Date.parse(iso) > days * DAY_MS;
const age = (iso: string, now: Date) => Math.floor((now.getTime() - Date.parse(iso)) / DAY_MS);

/** Agent task workspaces (repo copies with their dependencies) of tasks that ended. */
export const taskWorkspaces: RetentionRule = {
  category: "tareas terminadas",
  owner: "agent runner",
  async scan({ workDb, workDir, policy, now }) {
    if (!workDb || !workDir) return { candidates: [], unknown: [] };
    const root = join(workDir, "tasks");
    const read = workDb.prepare("SELECT status, updated_at FROM tasks WHERE id = ?");
    const candidates: Candidate[] = [];
    const unknown: Unknown[] = [];
    for (const id of await folders(root)) {
      const task = read.get(id) as { status: string; updated_at: string } | undefined;
      if (!task) {
        unknown.push({ category: this.category, path: join(root, id) });
        continue;
      }
      const days = task.status === "failed" ? policy.taskFailedDays : policy.taskDoneDays;
      if (!finalTaskStatuses.has(task.status as never) || !olderThan(task.updated_at, days, now)) continue;
      candidates.push({
        category: this.category,
        root,
        path: join(root, id),
        owner: this.owner,
        ref: id,
        reason: `tarea ${task.status === "accepted" ? "aceptada" : task.status === "failed" ? "fallida" : "cancelada"} hace ${age(task.updated_at, now)} días`,
        stillExpired: () => {
          const again = read.get(id) as { status: string; updated_at: string } | undefined;
          return Boolean(again && finalTaskStatuses.has(again.status as never) && olderThan(again.updated_at, days, now));
        },
      });
    }
    return { candidates, unknown };
  },
};

const WORKING_EDIT = new Set(["queued", "analyze", "plan", "prepare", "render", "verify"]);

/** Video edit folders: failed or replaced versions, leftovers of finished renders, and edits nobody used in a month. */
export const videoEdits: RetentionRule = {
  category: "ediciones de video",
  owner: "video worker",
  async scan({ db, dataDir, policy, now }) {
    const root = join(dataDir, "edits");
    const readEdit = db.prepare("SELECT updated_at FROM video_edits WHERE id = ?");
    const readVersions = db.prepare("SELECT version, status, updated_at FROM video_edit_versions WHERE edit_id = ? ORDER BY version");
    const candidates: Candidate[] = [];
    const unknown: Unknown[] = [];
    const versionsOf = (id: string) => readVersions.all(id) as { version: number; status: string; updated_at: string }[];
    const busy = (id: string) => versionsOf(id).some((version) => WORKING_EDIT.has(version.status));
    for (const id of await folders(root)) {
      const edit = readEdit.get(id) as { updated_at: string } | undefined;
      if (!edit) {
        unknown.push({ category: this.category, path: join(root, id) });
        continue;
      }
      const versions = versionsOf(id);
      if (versions.some((version) => WORKING_EDIT.has(version.status))) continue;
      const lastActivity = [edit.updated_at, ...versions.map((version) => version.updated_at)].sort().at(-1) ?? edit.updated_at;
      if (olderThan(lastActivity, policy.editIdleDays, now)) {
        candidates.push({ category: this.category, root, path: join(root, id), owner: this.owner, ref: id, reason: `edición sin uso hace ${age(lastActivity, now)} días`, stillExpired: () => !busy(id) });
        continue;
      }
      const latestReady = versions.filter((version) => version.status === "ready").at(-1)?.version;
      for (const version of versions) {
        const folder = join(root, id, `v${version.version}`);
        const replaced = version.status === "ready" && latestReady !== undefined && version.version < latestReady;
        const dead = version.status === "failed" || version.status === "cancelled";
        if (!(await stat(folder).catch(() => undefined))) continue;
        if ((replaced || dead) && olderThan(version.updated_at, policy.editVersionDays, now)) {
          candidates.push({
            category: this.category,
            root,
            path: folder,
            owner: this.owner,
            ref: `${id} v${version.version}`,
            reason: replaced ? `versión reemplazada por la ${latestReady} hace ${age(version.updated_at, now)} días` : `versión ${version.status === "failed" ? "fallida" : "cancelada"} hace ${age(version.updated_at, now)} días`,
            stillExpired: () => !busy(id),
          });
          continue;
        }
        for (const leftover of ["tmp", "render.mov", "mix.wav"]) {
          const path = join(folder, leftover);
          const info = await stat(path).catch(() => undefined);
          if (info && now.getTime() - info.mtimeMs > DAY_MS) candidates.push({ category: this.category, root, path, owner: this.owner, ref: `${id} v${version.version}`, reason: "temporal de un render que ya terminó", stillExpired: () => !busy(id) });
        }
      }
    }
    return { candidates, unknown };
  },
};

/** A text-to-speech cache kept under its size limit by dropping the oldest files first. */
function ttsCache(folder: string, category: string): RetentionRule {
  return {
    category,
    owner: "voz (ElevenLabs)",
    async scan({ dataDir, policy }) {
      const root = join(dataDir, folder);
      const names = await readdir(root).catch(() => [] as string[]);
      const entries = (await Promise.all(names.map(async (name) => ({ path: join(root, name), info: await stat(join(root, name)).catch(() => undefined) }))))
        .filter((entry) => entry.info?.isFile())
        .map((entry) => ({ path: entry.path, size: entry.info?.size ?? 0, mtime: entry.info?.mtimeMs ?? 0 }));
      let total = entries.reduce((sum, entry) => sum + entry.size, 0);
      const candidates: Candidate[] = [];
      for (const entry of entries.sort((a, b) => a.mtime - b.mtime)) {
        if (total <= policy.ttsCacheBytes * 0.9) break;
        total -= entry.size;
        candidates.push({ category, root, path: entry.path, owner: this.owner, reason: "la caché pasó su tamaño máximo; va lo más viejo", stillExpired: () => true });
      }
      return { candidates, unknown: [] };
    },
  };
}

export const voiceNoteCache = ttsCache("voice-notes/cache", "caché de notas de voz");
export const videoTtsCache = ttsCache("videos/cache/tts", "caché de voz de videos");

/** Construir's server operation requests and answers, once read. */
export const opsLeftovers: RetentionRule = {
  category: "operaciones del servidor",
  owner: "Construir",
  async scan({ workDir, policy, now }) {
    if (!workDir) return { candidates: [], unknown: [] };
    const candidates: Candidate[] = [];
    for (const [folder, days] of [
      ["results", policy.opsResultDays],
      ["requests", 1],
    ] as const) {
      const root = join(workDir, "ops", folder);
      const names = await readdir(root).catch(() => [] as string[]);
      for (const name of names) {
        const info = await stat(join(root, name)).catch(() => undefined);
        if (!info?.isFile() || now.getTime() - info.mtimeMs <= days * DAY_MS) continue;
        const reason = folder === "results" ? `respuesta de hace más de ${days} días` : "pedido que quedó a medio escribir";
        candidates.push({ category: this.category, root, path: join(root, name), owner: this.owner, reason, stillExpired: () => true });
      }
    }
    return { candidates, unknown: [] };
  },
};

export const RULES: readonly RetentionRule[] = [taskWorkspaces, videoEdits, voiceNoteCache, videoTtsCache, opsLeftovers];
