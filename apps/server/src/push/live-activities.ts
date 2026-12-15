import type { BuildChatState } from "@jarvis/contracts";
import type { Db } from "../db/database.js";
import type { ApnsEnvironment } from "./apns-devices.js";
import type { ApnsSender } from "./apns.js";
import { PushSendError } from "./sender.js";
import type { WorkActivityContent, WorkItem } from "./work-glance.js";

const MAX_OPEN_MS = 8 * 60 * 60_000;
const START_GRACE_MS = 3 * 60_000;
const MIN_UPDATE_GAP_MS = 10_000;
const DISMISS_AFTER_MS = 30 * 60_000;
const MAX_ACTIVITY_CHARS = 120;

export interface LiveActivityInput {
  id: string;
  /** `build` follows Construir; `work` follows the long process named by `ref`. */
  kind: "build" | "work";
  ref?: string;
  token: string;
  environment: ApnsEnvironment;
}

export interface OpenLiveActivity extends LiveActivityInput {
  createdAt: string;
  worked: boolean;
  sentState?: string;
  sentAt?: string;
}

interface Row {
  id: string;
  kind: "build" | "work";
  ref: string | null;
  token: string;
  environment: ApnsEnvironment;
  created_at: string;
  worked: number;
  sent_state: string | null;
  sent_at: string | null;
}

/** Live Activities the iPhone app started, kept until Construir finishes or Apple ends them. */
export class LiveActivityStore {
  constructor(private readonly db: Db) {}

  /** Stores a new activity, or the new token of one the app registered before; a `work` one needs its `ref`. */
  register(activity: LiveActivityInput, now = new Date()): void {
    if ((activity.kind === "work") !== (activity.ref !== undefined)) return;
    this.db
      .prepare(
        `INSERT INTO live_activities (id, kind, ref, token, environment, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET token = excluded.token, environment = excluded.environment`,
      )
      .run(activity.id, activity.kind, activity.ref ?? null, activity.token, activity.environment, now.toISOString());
  }

  open(): OpenLiveActivity[] {
    const rows = this.db.prepare("SELECT * FROM live_activities WHERE ended_at IS NULL ORDER BY created_at, id").all() as Row[];
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      ...(row.ref ? { ref: row.ref } : {}),
      token: row.token,
      environment: row.environment,
      createdAt: row.created_at,
      worked: row.worked === 1,
      ...(row.sent_state ? { sentState: row.sent_state } : {}),
      ...(row.sent_at ? { sentAt: row.sent_at } : {}),
    }));
  }

  markWorked(id: string): void {
    this.db.prepare("UPDATE live_activities SET worked = 1 WHERE id = ?").run(id);
  }

  recordSent(id: string, state: string, now: Date): void {
    this.db.prepare("UPDATE live_activities SET sent_state = ?, sent_at = ? WHERE id = ?").run(state, now.toISOString(), id);
  }

  end(id: string, now: Date): void {
    this.db.prepare("UPDATE live_activities SET ended_at = ? WHERE id = ? AND ended_at IS NULL").run(now.toISOString(), id);
  }
}

/** What the island and the Lock Screen show; the iPhone app decodes exactly these fields. */
export interface BuildActivityContent {
  /** Construir's status, or `queued` while a request waits for the agent to take it. */
  status: BuildChatState["status"] | "queued";
  activity: string;
  done: number;
  total: number;
  publication?: NonNullable<BuildChatState["publication"]>["status"];
  /** Seconds since 1970 when Construir resumes after the plan's limit. */
  resumeAt?: number;
}

/** Construir as its Live Activity needs it: what the owner sees, and whether a request still waits for the agent. */
export interface BuildProgress {
  state: BuildChatState;
  queued: boolean;
}

export function buildActivityContent(state: BuildChatState, queued = false): BuildActivityContent {
  const current = state.steps.find((step) => step.status === "in_progress")?.text;
  return {
    status: state.status === "idle" && queued ? "queued" : state.status,
    activity: (state.activity ?? current ?? "").slice(0, MAX_ACTIVITY_CHARS),
    done: state.steps.filter((step) => step.status === "completed").length,
    total: state.steps.length,
    ...(state.publication ? { publication: state.publication.status } : {}),
    ...(state.resumeAt ? { resumeAt: Math.floor(Date.parse(state.resumeAt) / 1000) } : {}),
  };
}

function publishing(content: BuildActivityContent): boolean {
  return content.publication === "queued" || content.publication === "running";
}

/**
 * Moves the app's Live Activities while the web app sleeps: an update whenever what one shows changes,
 * and its end once what it follows is over. Construir's ends when it is idle with nothing queued and
 * its publication, if any, is over; waiting for the plan's limit or a runner that is briefly offline
 * keeps it open, and one whose request never started working is ended after a short grace. A long
 * process's activity ends with how the process ended, or when the process is no longer listed.
 */
export class LiveActivityUpdater {
  constructor(
    private readonly store: LiveActivityStore,
    private readonly progress: () => BuildProgress,
    private readonly apns: Pick<ApnsSender, "sendLiveActivity">,
    private readonly work: (ref: string, now: Date) => WorkItem | undefined = () => undefined,
  ) {}

  /** Returns how many activities were updated or ended. */
  async runOnce(now: Date): Promise<number> {
    const open = this.store.open();
    if (open.length === 0) return 0;
    let build: { content: BuildActivityContent; finished: boolean } | undefined;
    let changed = 0;
    for (const activity of open) {
      if (activity.kind === "work") {
        if (await this.moveWork(activity, now)) changed++;
        continue;
      }
      build ??= this.buildState();
      if (await this.move(activity, build.content, build.finished, now)) changed++;
    }
    return changed;
  }

  private buildState(): { content: BuildActivityContent; finished: boolean } {
    const { state, queued } = this.progress();
    const content = buildActivityContent(state, queued);
    return { content, finished: state.status === "idle" && !queued && !publishing(content) };
  }

  private async moveWork(activity: OpenLiveActivity, now: Date): Promise<boolean> {
    const item = activity.ref ? this.work(activity.ref, now) : undefined;
    if (!item || Date.parse(activity.createdAt) < now.getTime() - MAX_OPEN_MS) {
      this.store.end(activity.id, now);
      return false;
    }
    return this.sendIfChanged(activity, item.content, now, item.content.state !== "working");
  }

  private async sendIfChanged(activity: OpenLiveActivity, content: BuildActivityContent | WorkActivityContent, now: Date, end: boolean): Promise<boolean> {
    if (end) return this.send(activity, content, now, true);
    const state = JSON.stringify(content);
    const recent = activity.sentAt !== undefined && now.getTime() - Date.parse(activity.sentAt) < MIN_UPDATE_GAP_MS;
    if (state === activity.sentState || recent) return false;
    return this.send(activity, content, now, false);
  }

  private async move(activity: OpenLiveActivity, content: BuildActivityContent, finished: boolean, now: Date): Promise<boolean> {
    const age = now.getTime() - Date.parse(activity.createdAt);
    if (age > MAX_OPEN_MS) {
      this.store.end(activity.id, now);
      return false;
    }
    const worked = activity.worked || content.status === "working" || content.status === "waiting";
    if (worked && !activity.worked) this.store.markWorked(activity.id);
    return this.sendIfChanged(activity, content, now, finished && (worked || age > START_GRACE_MS));
  }

  private async send(activity: OpenLiveActivity, content: BuildActivityContent | WorkActivityContent, now: Date, end: boolean): Promise<boolean> {
    try {
      await this.apns.sendLiveActivity(activity, {
        event: end ? "end" : "update",
        contentState: content,
        timestamp: now,
        ...(end ? { dismissAt: new Date(now.getTime() + DISMISS_AFTER_MS) } : {}),
      });
    } catch (error) {
      if (error instanceof PushSendError && error.isGone) this.store.end(activity.id, now);
      return false;
    }
    if (end) this.store.end(activity.id, now);
    else this.store.recordSent(activity.id, JSON.stringify(content), now);
    return true;
  }
}
