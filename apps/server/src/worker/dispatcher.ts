import type { Logger } from "pino";
import type { z } from "zod";
import type { Db } from "../db/database.js";
import { ConversationStore } from "../conversation/conversation-store.js";
import type { ApnsSender } from "../push/apns.js";
import { ApnsDeviceStore } from "../push/apns-devices.js";
import { DEFAULT_NOTIFICATION_LEVELS, PushNotification, type NotificationCategory, type NotificationLevel, type PushDelivery } from "../push/notification.js";
import { PushSendError, type PushSender } from "../push/sender.js";
import { PushSubscriptionStore } from "../push/subscriptions.js";
import { ChatPayload } from "./chat-messages.js";
import { Outbox, type ClaimedEntry } from "./outbox.js";

const MAX_PER_RUN = 100;

type Outcome = { status: "sent"; note?: string } | { status: "retry"; error: string } | { status: "dead"; error: string };

interface TargetStore {
  recordSuccess(id: string, now: Date): void;
  recordFailure(id: string): void;
  remove(id: string): void;
}

interface Tally {
  targets: number;
  delivered: number;
  failures: string[];
}

export interface DispatcherDeps {
  db: Db;
  log: Pick<Logger, "warn" | "error">;
  /** Absent when VAPID keys are not configured: push entries are closed without sending. */
  sender?: PushSender;
  /** Absent when APNs is not configured: the native app gets nothing and the web keeps every subscription. */
  apns?: Pick<ApnsSender, "send">;
  /** Approvals waiting for the owner, shown as the number on the app icon. */
  pendingApprovals?(now: Date): number;
  /** How the owner wants each category to arrive (Configuración); the first choices when absent. */
  notificationLevels?(): Record<NotificationCategory, NotificationLevel>;
}

/**
 * Delivers outbox entries. Chat messages are appended in the same transaction that closes the entry,
 * so they land once. Push delivery is at-least-once; the notification tag makes a repeat replace the first.
 */
export class OutboxDispatcher {
  private readonly outbox: Outbox;
  private readonly subscriptions: PushSubscriptionStore;
  private readonly devices: ApnsDeviceStore;
  private readonly conversations: ConversationStore;

  constructor(private readonly deps: DispatcherDeps) {
    this.outbox = new Outbox(deps.db);
    this.subscriptions = new PushSubscriptionStore(deps.db);
    this.devices = new ApnsDeviceStore(deps.db);
    this.conversations = new ConversationStore(deps.db);
  }

  /** Delivers every entry that is due at `now`. Returns how many were handled. */
  async runOnce(now: Date): Promise<number> {
    let handled = 0;
    for (let entry = this.outbox.claim(now); entry && handled < MAX_PER_RUN; entry = this.outbox.claim(now)) {
      await this.deliver(entry, now);
      handled++;
    }
    return handled;
  }

  private async deliver(entry: ClaimedEntry, now: Date): Promise<void> {
    if (entry.kind === "chat_message") return this.finish(entry, this.deliverChat(entry, now), now);
    return this.finish(entry, await this.deliverPush(entry, now), now);
  }

  private finish(entry: ClaimedEntry, outcome: Outcome | undefined, now: Date): void {
    if (!outcome) return;
    if (outcome.status === "sent") {
      this.outbox.markSent(entry, now, outcome.note);
      return;
    }
    const result = this.outbox.markFailed(entry, outcome.error, now, outcome.status === "dead");
    if (result === "dead") this.deps.log.error({ outboxId: entry.id, kind: entry.kind, error: outcome.error }, "outbox entry is dead");
    else if (result === "retry") this.deps.log.warn({ outboxId: entry.id, kind: entry.kind, attempts: entry.attempts, error: outcome.error }, "outbox delivery failed");
  }

  private deliverChat(entry: ClaimedEntry, now: Date): Outcome | undefined {
    const payload = parsePayload(entry.payloadJson, ChatPayload);
    if (!payload) return { status: "dead", error: "invalid_payload" };
    this.deps.db
      .transaction(() => {
        if (!this.outbox.markSent(entry, now)) return;
        const conversation = this.conversations.ownerConversation(payload.conversationId);
        this.conversations.appendMessage({ conversationId: conversation.id, turnId: null, role: "system", content: payload.text, cards: payload.cards });
      })
      .immediate();
    return undefined;
  }

  /**
   * The owner chose to get alerts only through the iPhone app (`docs/iphone/decisions.md`): the web
   * subscriptions get them only while the app is not installed or cannot be reached.
   */
  private async deliverPush(entry: ClaimedEntry, now: Date): Promise<Outcome> {
    const notification = parsePayload(entry.payloadJson, PushNotification);
    if (!notification) return { status: "dead", error: "invalid_payload" };
    const levels = this.deps.notificationLevels?.() ?? DEFAULT_NOTIFICATION_LEVELS;
    const level = notification.category ? levels[notification.category] : "sound";
    if (level === "off") return { status: "sent", note: "muted_by_owner" };
    const { sender, apns, pendingApprovals } = this.deps;
    if (!sender && !apns) return { status: "sent", note: "push_disabled" };

    const delivery: PushDelivery = {
      ...notification,
      ...(pendingApprovals ? { badge: pendingApprovals(now) } : {}),
      ...(level === "quiet" ? { silent: true } : {}),
    };
    const app = apns ? await this.deliverTo(this.devices.list(), this.devices, (device) => apns.send(device, delivery), now) : EMPTY_TALLY;
    const web =
      sender && app.delivered === 0 ? await this.deliverTo(this.subscriptions.list(), this.subscriptions, (subscription) => sender.send(subscription, delivery), now) : EMPTY_TALLY;

    const failures = [...app.failures, ...web.failures];
    if (app.delivered + web.delivered > 0) return { status: "sent" };
    if (app.targets + web.targets === 0) return { status: "sent", note: "no_subscriptions" };
    if (failures.length === 0) return { status: "sent", note: "subscriptions_gone" };
    return { status: "retry", error: failures[0] as string };
  }

  private async deliverTo<T extends { id: string }>(targets: T[], store: TargetStore, send: (target: T) => Promise<void>, now: Date): Promise<Tally> {
    const tally: Tally = { targets: targets.length, delivered: 0, failures: [] };
    for (const target of targets) {
      try {
        await send(target);
        store.recordSuccess(target.id, now);
        tally.delivered++;
      } catch (error) {
        const failure = error instanceof PushSendError ? error : new PushSendError("push_unknown_error");
        if (failure.isGone) {
          store.remove(target.id);
          continue;
        }
        store.recordFailure(target.id);
        tally.failures.push(failure.code);
      }
    }
    return tally;
  }
}

const EMPTY_TALLY: Tally = { targets: 0, delivered: 0, failures: [] };

function parsePayload<T>(json: string, schema: z.ZodType<T>): T | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
