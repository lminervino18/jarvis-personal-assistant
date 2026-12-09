import { readFileSync } from "node:fs";
import { DateTime } from "luxon";
import { z } from "zod";
import type { CalendarStore } from "../agenda/calendar-store.js";
import { sourceLabel } from "./lead-hunter.js";
import type { Lead, LeadStore } from "./lead-store.js";

export const COLUMNS = ["possible", "sent", "meeting", "building", "delivered", "paid"] as const;
export type Column = (typeof COLUMNS)[number];

const BOARD_WINDOW_MS = 7 * 24 * 3_600_000;
const MEETING_MS = 30 * 60_000;
const CALENDAR_LIMIT = 500;

const Settings = z.object({ meetUrl: z.url().startsWith("https://meet.google.com/").optional() });

export interface BoardCard {
  id: string;
  column: Column;
  source: string;
  kind: Lead["kind"];
  title: string;
  summary: string;
  reason: string;
  budget: string | null;
  score: number;
  url: string | null;
  proposal: string | null;
  amountUsd: number | null;
  meeting: { startUtc: string; location: string | null } | null;
  foundAt: string;
  updatedAt: string;
}

export interface Board {
  cards: BoardCard[];
  paidThisMonthUsd: number;
  /** The current month's name in Spanish, for «Cobrado en diciembre». */
  month: string;
}

export interface CalendarEntry {
  id: string;
  title: string;
  startUtc: string;
  endUtc: string | null;
  allDay: boolean;
  location: string | null;
  /** A meeting with a client from the board. */
  work: boolean;
}

export interface MoveRequest {
  to: Column | "lost";
  amountUsd?: number;
  /** When the meeting is: it goes to the agenda for 30 minutes with the owner's Meet link. */
  meetingAt?: string;
}

export type MoveOutcome = { ok: true; card: BoardCard } | { ok: false; error: "not_found" | "amount_required" };

export interface WorkBoardDeps {
  store: LeadStore;
  calendar: CalendarStore;
  /** JSON with the owner's fixed Meet link, kept on the server outside Git. */
  settingsPath: string;
  timezone: string;
}

/** The owner's freelance work: the clients board, the meetings it puts in the agenda, and the agenda itself. */
export class WorkBoard {
  constructor(private readonly deps: WorkBoardDeps) {}

  board(now: Date): Board {
    const month = DateTime.fromJSDate(now).setZone(this.deps.timezone).startOf("month");
    return {
      cards: this.deps.store.board(new Date(now.getTime() - BOARD_WINDOW_MS)).map((lead) => this.card(lead)),
      paidThisMonthUsd: this.deps.store.paidSince(month.toJSDate()),
      month: month.setLocale("es").toFormat("LLLL"),
    };
  }

  move(id: string, request: MoveRequest, now: Date): MoveOutcome {
    const lead = this.deps.store.get(id);
    if (!lead || lead.status === "skipped") return { ok: false, error: "not_found" };
    if (request.to === "paid" && !request.amountUsd) return { ok: false, error: "amount_required" };
    const meetingEventId = request.to === "meeting" && request.meetingAt ? this.schedule(lead, request.meetingAt, now) : undefined;
    if (request.to === "lost") this.cancelMeeting(lead, now);
    const status = request.to === "possible" ? (lead.proposal ? "proposed" : "new") : request.to;
    const moved = this.deps.store.move(
      id,
      { status, ...(request.to === "paid" ? { amountUsd: Math.round(request.amountUsd as number) } : {}), ...(meetingEventId ? { meetingEventId } : {}) },
      now,
    );
    return { ok: true, card: this.card(moved as Lead) };
  }

  /** Replaces a proposal with the owner's version; a possible client with a new proposal stays on the board. */
  editProposal(id: string, proposal: string, now: Date): BoardCard | undefined {
    const lead = this.deps.store.get(id);
    if (!lead || lead.status === "skipped") return undefined;
    if (lead.status === "new" && lead.kind === "job") this.deps.store.move(id, { status: "proposed" }, now);
    const edited = this.deps.store.setProposal(id, proposal, now);
    return edited ? this.card(edited) : undefined;
  }

  /** The agenda between two instants, with the client meetings marked. */
  calendar(fromUtc: string, toUtc: string): CalendarEntry[] {
    const work = this.deps.store.meetingEventIds();
    return this.deps.calendar.occurrences(fromUtc, toUtc, CALENDAR_LIMIT).occurrences.map(({ event, startUtc, endUtc }) => ({
      id: event.id,
      title: event.title,
      startUtc,
      endUtc,
      allDay: event.allDay,
      location: event.location,
      work: work.has(event.id),
    }));
  }

  private card(lead: Lead): BoardCard {
    const event = lead.meetingEventId ? this.deps.calendar.get(lead.meetingEventId) : undefined;
    return {
      id: lead.id,
      column: lead.status === "new" || lead.status === "proposed" ? "possible" : (lead.status as Column),
      source: sourceLabel(lead.source),
      kind: lead.kind,
      title: lead.title,
      summary: lead.summary,
      reason: lead.reason,
      budget: lead.budget,
      score: lead.score,
      url: lead.url,
      proposal: lead.proposal,
      amountUsd: lead.amountUsd,
      meeting: event?.status === "confirmed" ? { startUtc: event.startUtc, location: event.location } : null,
      foundAt: lead.foundAt,
      updatedAt: lead.updatedAt,
    };
  }

  private schedule(lead: Lead, meetingAt: string, now: Date): string {
    const start = new Date(meetingAt);
    const startUtc = start.toISOString();
    const endUtc = new Date(start.getTime() + MEETING_MS).toISOString();
    const location = this.meetUrl();
    const existing = lead.meetingEventId ? this.deps.calendar.get(lead.meetingEventId) : undefined;
    if (existing) {
      this.deps.calendar.update(existing.id, { startUtc, endUtc, status: "confirmed", ...(location ? { location } : {}) }, now);
      return existing.id;
    }
    return this.deps.calendar.create(
      { title: `Reunión: ${lead.title}`, startUtc, endUtc, timezone: this.deps.timezone, ...(location ? { location } : {}), ...(lead.url ? { notes: lead.url } : {}) },
      now,
    ).id;
  }

  private cancelMeeting(lead: Lead, now: Date): void {
    const event = lead.meetingEventId ? this.deps.calendar.get(lead.meetingEventId) : undefined;
    if (event?.status === "confirmed" && Date.parse(event.startUtc) > now.getTime()) this.deps.calendar.update(event.id, { status: "cancelled" }, now);
  }

  private meetUrl(): string | undefined {
    try {
      return Settings.parse(JSON.parse(readFileSync(this.deps.settingsPath, "utf8"))).meetUrl;
    } catch {
      return undefined;
    }
  }
}
