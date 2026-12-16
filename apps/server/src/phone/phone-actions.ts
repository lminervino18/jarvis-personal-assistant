import { randomUUID } from "node:crypto";
import type { PhoneActionKind } from "@jarvis/contracts";
import type { Db } from "../db/database.js";

type PhoneValues = Record<string, string | number | boolean>;

/** Something JARVIS asks the iPhone app to do. */
export interface PhoneAction {
  id: string;
  kind: PhoneActionKind;
  payload: PhoneValues;
}

/** An iPhone app connection, and the kinds of action its version runs. */
export interface PhoneLink {
  kinds: ReadonlySet<PhoneActionKind>;
  send(action: PhoneAction): void;
}

export type PhoneAnswer = { ok: true; result: PhoneValues } | { ok: false; error: string };

/**
 * How an action went: `done` or `failed` when the iPhone answered in time; `pending` when it is kept
 * for the iPhone to take once it connects; `offline` when no connected iPhone runs that kind.
 */
export type PhoneOutcome =
  | { id: string; state: "done"; result: PhoneValues }
  | { id: string; state: "failed"; error: string }
  | { id: string; state: "pending" | "offline" };

/** A kept action as the owner's tools list it. */
export interface KeptAction {
  id: string;
  kind: PhoneActionKind;
  payload: PhoneValues;
  state: "pending" | "done" | "failed" | "expired" | "cancelled";
  createdAt: string;
  expiresAt: string;
}

/** Kinds kept until the iPhone takes them; a reading of the location only makes sense right away. */
const KEPT: ReadonlySet<PhoneActionKind> = new Set(["alarm", "timer", "alarm_cancel", "place_reminder"]);
const KEEP_SETTLED_DAYS = 30;

interface Row {
  id: string;
  kind: PhoneActionKind;
  payload: string;
  state: KeptAction["state"];
  created_at: string;
  expires_at: string;
}

/**
 * The queue of phone actions (`docs/iphone/architecture.md`). Each action goes to every connected
 * iPhone app that runs its kind; the app answers once per id, so a repeat delivery changes nothing.
 * Alarms and reminders wait in `phone_actions` until the app connects or their time passes.
 */
export class PhoneActions {
  private readonly links = new Set<PhoneLink>();
  private readonly waiting = new Map<string, (answer: PhoneAnswer) => void>();

  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Starts sending actions to an app connection, beginning with those it missed; returns how to stop. */
  attach(link: PhoneLink): () => void {
    this.links.add(link);
    for (const action of this.pending()) if (link.kinds.has(action.kind)) link.send(action);
    return () => {
      this.links.delete(link);
    };
  }

  /** True while an iPhone app is connected, whatever it runs. */
  connected(): boolean {
    return this.links.size > 0;
  }

  /** Sends an action and waits up to `waitMs` for the iPhone's answer. Kept kinds need `expiresAt`. */
  async run(kind: PhoneActionKind, payload: PhoneValues, options: { waitMs: number; expiresAt?: Date }): Promise<PhoneOutcome> {
    const id = randomUUID();
    const kept = KEPT.has(kind);
    if (kept) {
      const at = this.now().toISOString();
      const expiresAt = (options.expiresAt ?? this.now()).toISOString();
      this.db
        .prepare("INSERT INTO phone_actions (id, kind, payload, state, created_at, expires_at) VALUES (?, ?, ?, 'pending', ?, ?)")
        .run(id, kind, JSON.stringify(payload), at, expiresAt);
    }
    const targets = [...this.links].filter((link) => link.kinds.has(kind));
    if (targets.length === 0) return { id, state: kept ? "pending" : "offline" };

    let timer: NodeJS.Timeout | undefined;
    const answer = await new Promise<PhoneAnswer | undefined>((resolve) => {
      this.waiting.set(id, resolve);
      timer = setTimeout(() => resolve(undefined), options.waitMs);
      for (const link of kind === "market_read" ? targets.slice(0, 1) : targets) link.send({ id, kind, payload });
    });
    clearTimeout(timer);
    this.waiting.delete(id);
    if (!answer) return kept ? { id, state: "pending" } : { id, state: "failed", error: "El iPhone no contestó a tiempo." };
    return answer.ok ? { id, state: "done", result: answer.result } : { id, state: "failed", error: answer.error };
  }

  /** The iPhone's answer to an action; only the first answer counts. */
  settle(id: string, answer: PhoneAnswer): void {
    this.db
      .prepare("UPDATE phone_actions SET state = ?, settled_at = ?, result = ?, error = ? WHERE id = ? AND state = 'pending'")
      .run(answer.ok ? "done" : "failed", this.now().toISOString(), answer.ok ? JSON.stringify(answer.result) : null, answer.ok ? null : answer.error, id);
    this.waiting.get(id)?.(answer);
  }

  /** Stops a kept action from reaching the iPhone; false when it was not waiting. */
  cancel(id: string): boolean {
    return this.db.prepare("UPDATE phone_actions SET state = 'cancelled', settled_at = ? WHERE id = ? AND state IN ('pending', 'done')")
      .run(this.now().toISOString(), id).changes > 0;
  }

  /** A kept action by id. */
  find(id: string): KeptAction | undefined {
    const row = this.db.prepare("SELECT * FROM phone_actions WHERE id = ?").get(id) as Row | undefined;
    return row ? kept(row) : undefined;
  }

  /** Kept actions of these kinds whose time has not come yet and that were not cancelled or refused. */
  upcoming(kinds: PhoneActionKind[]): KeptAction[] {
    this.expire();
    const marks = kinds.map(() => "?").join(", ");
    return (this.db.prepare(`SELECT * FROM phone_actions WHERE kind IN (${marks}) AND state IN ('pending', 'done') AND expires_at > ? ORDER BY expires_at`)
      .all(...kinds, this.now().toISOString()) as Row[]).map(kept);
  }

  private pending(): PhoneAction[] {
    this.expire();
    return (this.db.prepare("SELECT * FROM phone_actions WHERE state = 'pending' ORDER BY created_at").all() as Row[])
      .map((row) => ({ id: row.id, kind: row.kind, payload: JSON.parse(row.payload) as PhoneValues }));
  }

  private expire(): void {
    const now = this.now();
    this.db.prepare("UPDATE phone_actions SET state = 'expired', settled_at = ? WHERE state = 'pending' AND expires_at <= ?").run(now.toISOString(), now.toISOString());
    const old = new Date(now.getTime() - KEEP_SETTLED_DAYS * 86_400_000).toISOString();
    this.db.prepare("DELETE FROM phone_actions WHERE state <> 'pending' AND expires_at < ?").run(old);
  }
}

function kept(row: Row): KeptAction {
  return {
    id: row.id,
    kind: row.kind,
    payload: JSON.parse(row.payload) as PhoneValues,
    state: row.state,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}
