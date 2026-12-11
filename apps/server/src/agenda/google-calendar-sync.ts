import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import type { Logger } from "pino";
import type { Db } from "../db/database.js";
import { CalendarApiError, type GoogleCalendarClient, type GoogleEvent, type GoogleEventBody } from "../integrations/calendar/calendar-client.js";
import { checkRule } from "./recurrence.js";

const LABEL = "personal";
const CALENDAR_NAME = "JARVIS";
const CALENDAR_KEY = "google_calendar:id";
const TOKEN_KEY = "google_calendar:sync_token";
const PUSH_LIMIT = 50;
const PAST_MS = 30 * 24 * 3_600_000;
const UNTITLED = "(sin título)";

interface Row {
  id: string;
  title: string;
  start_utc: string;
  end_utc: string | null;
  timezone: string;
  all_day: number;
  rrule: string | null;
  location: string | null;
  notes: string | null;
  status: "confirmed" | "cancelled";
  updated_at: string;
  google_event_id: string | null;
  google_synced_at: string | null;
}

interface Fields {
  title: string;
  startUtc: string;
  endUtc: string | null;
  timezone: string;
  allDay: boolean;
  rrule: string | null;
  location: string | null;
  notes: string | null;
}

export interface GoogleCalendarSyncDeps {
  db: Db;
  client: Pick<GoogleCalendarClient, "exists" | "createCalendar" | "insertEvent" | "updateEvent" | "deleteEvent" | "changes">;
  /** Whether the personal Google account granted the calendar scope. */
  ready(): boolean;
  timezone: string;
  log: Pick<Logger, "warn">;
}

const COLUMNS = "id, title, start_utc, end_utc, timezone, all_day, rrule, location, notes, status, updated_at, google_event_id, google_synced_at";

function isMissing(error: unknown): boolean {
  return error instanceof CalendarApiError && (error.reason === "not_found" || error.reason === "gone");
}

function localDate(utcIso: string, zone: string, plusDays = 0): string {
  return DateTime.fromISO(utcIso, { zone: "utc" }).setZone(zone).plus({ days: plusDays }).toISODate() as string;
}

function toUtc(iso: string, zone?: string): string {
  return DateTime.fromISO(iso, { zone: zone ?? "utc" }).toUTC().toISO() as string;
}

/** The Google event for a JARVIS event. All-day ends are exclusive in both. */
export function googleBody(row: Row): GoogleEventBody {
  const zone = row.timezone;
  const startDate = localDate(row.start_utc, zone);
  const endDate = row.end_utc ? localDate(row.end_utc, zone) : "";
  const time =
    row.all_day === 1
      ? { start: { date: startDate }, end: { date: endDate > startDate ? endDate : localDate(row.start_utc, zone, 1) } }
      : { start: { dateTime: row.start_utc, timeZone: zone }, end: { dateTime: row.end_utc ?? row.start_utc, timeZone: zone } };
  return {
    summary: row.title,
    ...(row.notes ? { description: row.notes } : {}),
    ...(row.location ? { location: row.location } : {}),
    ...time,
    ...(row.rrule ? { recurrence: [`RRULE:${row.rrule}`] } : {}),
    extendedProperties: { private: { jarvisId: row.id } },
  };
}

/** A Google event as JARVIS stores it, or undefined when JARVIS cannot represent it. */
export function fromGoogle(event: GoogleEvent, defaultZone: string): Fields | undefined {
  const zone = event.start?.timeZone ?? defaultZone;
  const rule = event.recurrence?.find((line) => line.toUpperCase().startsWith("RRULE:"));
  const checked = rule ? checkRule(rule, zone) : undefined;
  if (checked && "error" in checked) return undefined;
  const common = { title: event.summary?.trim() || UNTITLED, timezone: zone, rrule: checked?.rule ?? null, location: event.location ?? null, notes: event.description ?? null };
  if (event.start?.date) {
    const startUtc = toUtc(event.start.date, zone);
    const endUtc = event.end?.date ? toUtc(event.end.date, zone) : toUtc(DateTime.fromISO(event.start.date).plus({ days: 1 }).toISODate() as string, zone);
    return { ...common, startUtc, endUtc, allDay: true };
  }
  if (!event.start?.dateTime) return undefined;
  const startUtc = toUtc(event.start.dateTime);
  const endUtc = event.end?.dateTime ? toUtc(event.end.dateTime) : null;
  return { ...common, startUtc, endUtc: endUtc === startUtc ? null : endUtc, allDay: false };
}

function sameFields(row: Row, fields: Fields): boolean {
  const sameTime = (a: string | null, b: string | null) => (a === null || b === null ? a === b : Date.parse(a) === Date.parse(b));
  return (
    row.status === "confirmed" &&
    row.title === fields.title &&
    sameTime(row.start_utc, fields.startUtc) &&
    sameTime(row.end_utc, fields.endUtc) &&
    (row.all_day === 1) === fields.allDay &&
    row.rrule === fields.rrule &&
    row.location === fields.location &&
    row.notes === fields.notes
  );
}

/**
 * Keeps JARVIS's agenda and a «JARVIS» calendar in the owner's Google account in step, both ways.
 * An edit in JARVIS not yet sent wins over one made in Google meanwhile. Changes to a single
 * occurrence of a repeating event, and rules JARVIS cannot repeat, stay in Google only.
 */
export class GoogleCalendarSync {
  private running = false;

  constructor(private readonly deps: GoogleCalendarSyncDeps) {}

  async runOnce(now: Date): Promise<void> {
    if (this.running || !this.deps.ready()) return;
    this.running = true;
    try {
      const calendarId = await this.calendar(now);
      await this.push(calendarId, now);
      await this.pull(calendarId, now);
    } catch (error) {
      this.deps.log.warn({ reason: error instanceof CalendarApiError ? error.reason : error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "google calendar sync failed");
    } finally {
      this.running = false;
    }
  }

  /** The «JARVIS» calendar; when the owner deleted it, a new one gets every event again. */
  private async calendar(now: Date): Promise<string> {
    const known = this.cursor(CALENDAR_KEY);
    if (known && (await this.deps.client.exists(LABEL, known))) return known;
    const id = await this.deps.client.createCalendar(LABEL, CALENDAR_NAME, this.deps.timezone);
    this.deps.db
      .transaction(() => {
        this.saveCursor(CALENDAR_KEY, id, now);
        this.deps.db.prepare("DELETE FROM sync_cursors WHERE name = ?").run(TOKEN_KEY);
        this.deps.db.prepare("UPDATE calendar_events SET google_event_id = NULL, google_synced_at = NULL").run();
      })
      .immediate();
    return id;
  }

  private async push(calendarId: string, now: Date): Promise<void> {
    const rows = this.deps.db
      .prepare(
        `SELECT ${COLUMNS} FROM calendar_events
         WHERE (google_synced_at IS NULL OR updated_at > google_synced_at)
           AND (google_event_id IS NOT NULL OR (status = 'confirmed' AND (start_utc >= ? OR rrule IS NOT NULL)))
         ORDER BY updated_at LIMIT ?`,
      )
      .all(new Date(now.getTime() - PAST_MS).toISOString(), PUSH_LIMIT) as Row[];
    for (const row of rows) {
      const googleId = await this.pushOne(calendarId, row);
      this.deps.db.prepare("UPDATE calendar_events SET google_event_id = ?, google_synced_at = ? WHERE id = ?").run(googleId, row.updated_at, row.id);
    }
  }

  private async pushOne(calendarId: string, row: Row): Promise<string | null> {
    const { client } = this.deps;
    if (row.status === "cancelled") {
      if (row.google_event_id) await client.deleteEvent(LABEL, calendarId, row.google_event_id);
      return row.google_event_id;
    }
    if (row.google_event_id) {
      try {
        await client.updateEvent(LABEL, calendarId, row.google_event_id, googleBody(row));
        return row.google_event_id;
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
    return client.insertEvent(LABEL, calendarId, googleBody(row));
  }

  private async pull(calendarId: string, now: Date): Promise<void> {
    const { client } = this.deps;
    let changes;
    try {
      changes = await client.changes(LABEL, calendarId, this.cursor(TOKEN_KEY));
    } catch (error) {
      if (!(error instanceof CalendarApiError && error.reason === "gone")) throw error;
      changes = await client.changes(LABEL, calendarId, undefined);
    }
    const { events, syncToken } = changes;
    this.deps.db
      .transaction(() => {
        for (const event of events) this.apply(event, now);
        this.saveCursor(TOKEN_KEY, syncToken, now);
      })
      .immediate();
  }

  private apply(event: GoogleEvent, now: Date): void {
    if (event.recurringEventId) return;
    const { db } = this.deps;
    const jarvisId = event.extendedProperties?.private?.jarvisId;
    const row = (db.prepare(`SELECT ${COLUMNS} FROM calendar_events WHERE google_event_id = ?`).get(event.id) ??
      (jarvisId ? db.prepare(`SELECT ${COLUMNS} FROM calendar_events WHERE id = ?`).get(jarvisId) : undefined)) as Row | undefined;
    if (row && (row.google_synced_at === null || row.updated_at > row.google_synced_at)) return;
    const at = now.toISOString();
    if (event.status === "cancelled") {
      if (row && row.status !== "cancelled") {
        db.prepare("UPDATE calendar_events SET status = 'cancelled', updated_at = ?, google_synced_at = ? WHERE id = ?").run(at, at, row.id);
      }
      return;
    }
    const fields = fromGoogle(event, this.deps.timezone);
    if (!fields) return;
    if (row && sameFields(row, fields)) return;
    const values = [fields.title, fields.startUtc, fields.endUtc, fields.timezone, fields.allDay ? 1 : 0, fields.rrule, fields.location, fields.notes];
    if (row) {
      db.prepare(
        `UPDATE calendar_events SET title = ?, start_utc = ?, end_utc = ?, timezone = ?, all_day = ?, rrule = ?, location = ?, notes = ?,
           status = 'confirmed', google_event_id = ?, updated_at = ?, google_synced_at = ? WHERE id = ?`,
      ).run(...values, event.id, at, at, row.id);
      return;
    }
    db.prepare(
      `INSERT INTO calendar_events (title, start_utc, end_utc, timezone, all_day, rrule, location, notes, id, status, google_event_id, created_at, updated_at, google_synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?)`,
    ).run(...values, randomUUID(), event.id, at, at, at);
  }

  private cursor(name: string): string | undefined {
    const row = this.deps.db.prepare("SELECT value FROM sync_cursors WHERE name = ?").get(name) as { value: string } | undefined;
    return row?.value;
  }

  private saveCursor(name: string, value: string, now: Date): void {
    this.deps.db
      .prepare(
        `INSERT INTO sync_cursors (name, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(name, value, now.toISOString());
  }
}
