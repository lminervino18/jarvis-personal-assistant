import { randomUUID } from "node:crypto";
import type { PhoneActionKind, PhoneDevice } from "@jarvis/contracts";
import type { Db } from "../db/database.js";

type PhoneValues = Record<string, string | number | boolean>;

/** Something JARVIS asks the iPhone app to do. */
export interface PhoneAction {
  id: string;
  kind: PhoneActionKind;
  payload: PhoneValues;
}

/** An iPhone app connection, or a browser that reads where it is, and the kinds of action it runs. */
export interface PhoneLink {
  kinds: ReadonlySet<PhoneActionKind>;
  device: PhoneDevice;
  /** When the owner last wrote or spoke through this connection, in ms since 1970; 0 when never. */
  usedAt(): number;
  /** False when the app did not answer a ping within `timeoutMs`: iOS suspended it or its network dropped. */
  awake(timeoutMs: number): Promise<boolean>;
  send(action: PhoneAction): void;
}

export type PhoneAnswer = { ok: true; result: PhoneValues } | { ok: false; error: string };

/**
 * How an action went: `done` or `failed` when the device answered, `failed` with `timedOut` when it did
 * not answer in time; `pending` when it is kept for the iPhone to take once it connects; `offline` when
 * no awake connection runs that kind.
 */
export type PhoneOutcome =
  | { id: string; state: "done"; result: PhoneValues; device: PhoneDevice }
  | { id: string; state: "failed"; error: string; device: PhoneDevice; timedOut?: true }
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
/** How long a connection has to answer a ping before an action skips it. */
const PROBE_MS = 2_500;
/** A browser only acts for the owner while he is using it: its location is where he is. */
const BROWSER_IN_USE_MS = 3 * 60_000;

interface Row {
  id: string;
  kind: PhoneActionKind;
  payload: string;
  state: KeptAction["state"];
  created_at: string;
  expires_at: string;
}

/**
 * The queue of phone actions (`docs/iphone/architecture.md`). Alarms and reminders go to every
 * connected iPhone app that runs their kind and wait in `phone_actions` until the app connects or
 * their time passes; the app answers once per id, so a repeat delivery changes nothing. A reading of
 * the location or of Mercado Libre goes to one awake connection and is never kept.
 */
export class PhoneActions {
  private readonly links = new Set<PhoneLink>();
  private readonly waiting = new Map<string, (answer: PhoneAnswer) => void>();
  private lastPlace?: { lat: number; lng: number; at: number };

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
    return [...this.links].some((link) => link.device === "iphone");
  }

  /** True while a connection that runs `kind` is attached, awake or not. */
  supports(kind: PhoneActionKind): boolean {
    return [...this.links].some((link) => link.kinds.has(kind));
  }

  /**
   * Sends an action and waits up to `waitMs` for the answer. Kept kinds need `expiresAt` and go to
   * every connection that runs them; the rest go to one awake connection, the iPhone first. Connections
   * that do not answer a ping are skipped, so a sleeping app answers `offline` or `pending` at once.
   */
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
    const capable = [...this.links].filter((link) => link.kinds.has(kind));
    const awake = this.inUse(await awakeLinks(capable));
    const chosen = kept ? awake[0] : preferred(awake);
    if (!chosen) {
      if (kept) for (const link of capable) link.send({ id, kind, payload });
      return { id, state: kept ? "pending" : "offline" };
    }

    let timer: NodeJS.Timeout | undefined;
    const answer = await new Promise<PhoneAnswer | undefined>((resolve) => {
      this.waiting.set(id, resolve);
      timer = setTimeout(() => resolve(undefined), options.waitMs);
      for (const link of kept ? capable : [chosen]) link.send({ id, kind, payload });
    });
    clearTimeout(timer);
    this.waiting.delete(id);
    const device = chosen.device;
    if (!answer) return kept ? { id, state: "pending" } : { id, state: "failed", error: "No contestó a tiempo.", device, timedOut: true };
    return answer.ok ? { id, state: "done", result: answer.result, device } : { id, state: "failed", error: answer.error, device };
  }

  /** Keeps the latest reading of where the owner is, in memory only, so a place shown soon after can say how far it is. */
  rememberPlace(place: { lat: number; lng: number }): void {
    this.lastPlace = { lat: place.lat, lng: place.lng, at: this.now().getTime() };
  }

  /** The latest reading of where the owner is, while it is younger than `maxAgeMs`. */
  recentPlace(maxAgeMs: number): { lat: number; lng: number } | undefined {
    const place = this.lastPlace;
    if (!place || this.now().getTime() - place.at > maxAgeMs) return undefined;
    return { lat: place.lat, lng: place.lng };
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

  private inUse(links: PhoneLink[]): PhoneLink[] {
    const since = this.now().getTime() - BROWSER_IN_USE_MS;
    return links.filter((link) => link.device === "iphone" || link.usedAt() >= since);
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

async function awakeLinks(links: PhoneLink[]): Promise<PhoneLink[]> {
  const awake = await Promise.all(links.map((link) => link.awake(PROBE_MS).catch(() => false)));
  return links.filter((_, index) => awake[index]);
}

function preferred(links: PhoneLink[]): PhoneLink | undefined {
  return links.toSorted((a, b) => Number(b.device === "iphone") - Number(a.device === "iphone") || b.usedAt() - a.usedAt())[0];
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
