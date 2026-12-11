import { describe, expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { CalendarApiError, type GoogleEvent, type GoogleEventBody } from "../integrations/calendar/calendar-client.js";
import { CalendarStore } from "./calendar-store.js";
import { GoogleCalendarSync } from "./google-calendar-sync.js";

const ZONE = "America/Argentina/Buenos_Aires";
const NOW = new Date("2026-12-11T15:00:00.000Z");
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

class FakeGoogle {
  readonly calendars = new Set<string>();
  readonly events = new Map<string, GoogleEvent>();
  readonly inserted: GoogleEventBody[] = [];
  readonly deleted: string[] = [];
  expireToken = false;
  private changed: GoogleEvent[] = [];
  private ids = 0;

  async exists(_label: string, id: string) {
    return this.calendars.has(id);
  }

  async createCalendar() {
    const id = `cal-${this.calendars.size + 1}`;
    this.calendars.add(id);
    return id;
  }

  async insertEvent(_label: string, _calendar: string, body: GoogleEventBody) {
    const id = `g-${++this.ids}`;
    this.inserted.push(body);
    this.edit({ id, status: "confirmed", ...body });
    return id;
  }

  async updateEvent(_label: string, _calendar: string, id: string, body: GoogleEventBody) {
    if (!this.events.has(id)) throw new CalendarApiError("not_found");
    this.edit({ id, status: "confirmed", ...body });
  }

  async deleteEvent(_label: string, _calendar: string, id: string) {
    this.deleted.push(id);
    this.edit({ id, status: "cancelled" });
  }

  async changes(_label: string, _calendar: string, token: string | undefined) {
    if (token && this.expireToken) {
      this.expireToken = false;
      throw new CalendarApiError("gone");
    }
    const events = token ? this.changed : [...this.events.values()];
    this.changed = [];
    return { events, syncToken: `token-${Date.now()}` };
  }

  /** The owner changes the calendar from the phone. */
  edit(event: GoogleEvent) {
    this.events.set(event.id, event);
    this.changed.push(event);
  }
}

function setup(ready = true) {
  const db = openMigratedDatabase(":memory:");
  const google = new FakeGoogle();
  const sync = new GoogleCalendarSync({ db, client: google, ready: () => ready, timezone: ZONE, log: { warn: () => {} } });
  return { db, google, sync, store: new CalendarStore(db) };
}

const row = (db: ReturnType<typeof openMigratedDatabase>, id: string) =>
  db.prepare("SELECT title, start_utc, end_utc, all_day, status, google_event_id FROM calendar_events WHERE id = ?").get(id);

describe("Google Calendar sync", () => {
  it("creates the JARVIS calendar once and sends each new event to it a single time", async () => {
    const { db, google, sync, store } = setup();
    const event = store.create({ title: "Dentista", startUtc: "2026-12-17T13:00:00.000Z", endUtc: "2026-12-17T14:00:00.000Z", timezone: ZONE, location: "Cabildo 1000" }, NOW);
    store.create({ title: "Viejo", startUtc: "2026-10-01T13:00:00.000Z", timezone: ZONE }, NOW);

    await sync.runOnce(NOW);
    await sync.runOnce(later(1));

    expect([...google.calendars]).toEqual(["cal-1"]);
    expect(google.inserted).toEqual([
      {
        summary: "Dentista",
        location: "Cabildo 1000",
        start: { dateTime: "2026-12-17T13:00:00.000Z", timeZone: ZONE },
        end: { dateTime: "2026-12-17T14:00:00.000Z", timeZone: ZONE },
        extendedProperties: { private: { jarvisId: event.id } },
      },
    ]);
    expect(row(db, event.id)).toMatchObject({ title: "Dentista", status: "confirmed", google_event_id: "g-1" });
  });

  it("brings events created or changed on the phone, and a JARVIS edit not yet sent wins", async () => {
    const { db, google, sync, store } = setup();
    const event = store.create({ title: "Reunión", startUtc: "2026-12-18T15:00:00.000Z", timezone: ZONE }, NOW);
    await sync.runOnce(NOW);

    google.edit({ id: "phone-1", status: "confirmed", summary: "Cumple de Ana", start: { date: "2026-12-20" }, end: { date: "2026-12-21" } });
    google.edit({ id: "g-1", status: "confirmed", summary: "Reunión movida", start: { dateTime: "2026-12-18T17:00:00-03:00" }, end: { dateTime: "2026-12-18T17:00:00-03:00" } });
    await sync.runOnce(later(1));

    expect(row(db, event.id)).toMatchObject({ title: "Reunión movida", start_utc: "2026-12-18T20:00:00.000Z", end_utc: null });
    expect(db.prepare("SELECT title, start_utc, end_utc, all_day FROM calendar_events WHERE google_event_id = 'phone-1'").get()).toEqual({
      title: "Cumple de Ana",
      start_utc: "2026-12-20T03:00:00.000Z",
      end_utc: "2026-12-21T03:00:00.000Z",
      all_day: 1,
    });

    store.update(event.id, { title: "Reunión con Juan" }, later(2));
    google.edit({ id: "g-1", status: "confirmed", summary: "Cambio del teléfono", start: { dateTime: "2026-12-18T20:00:00Z" }, end: { dateTime: "2026-12-18T20:00:00Z" } });
    await sync.runOnce(later(3));
    expect(row(db, event.id)).toMatchObject({ title: "Reunión con Juan" });
    expect(google.events.get("g-1")?.summary).toBe("Reunión con Juan");
  });

  it("keeps an all-day event the same both ways", async () => {
    const { db, google, sync, store } = setup();
    const event = store.create({ title: "Feriado", startUtc: "2026-12-25T03:00:00.000Z", endUtc: "2026-12-26T03:00:00.000Z", allDay: true, timezone: ZONE }, NOW);
    await sync.runOnce(NOW);
    expect(google.inserted[0]).toMatchObject({ start: { date: "2026-12-25" }, end: { date: "2026-12-26" } });
    await sync.runOnce(later(1));
    expect(row(db, event.id)).toMatchObject({ start_utc: "2026-12-25T03:00:00.000Z", end_utc: "2026-12-26T03:00:00.000Z", all_day: 1 });
  });

  it("deletes in Google what JARVIS cancelled, and cancels in JARVIS what was deleted on the phone", async () => {
    const { db, google, sync, store } = setup();
    const kept = store.create({ title: "Gimnasio", startUtc: "2026-12-15T22:00:00.000Z", timezone: ZONE }, NOW);
    const dropped = store.create({ title: "Corte de pelo", startUtc: "2026-12-16T22:00:00.000Z", timezone: ZONE }, NOW);
    await sync.runOnce(NOW);

    store.update(dropped.id, { status: "cancelled" }, later(1));
    google.edit({ id: "g-1", status: "cancelled" });
    await sync.runOnce(later(2));

    expect(google.deleted).toEqual(["g-2"]);
    expect(row(db, kept.id)).toMatchObject({ status: "cancelled" });
    expect(row(db, dropped.id)).toMatchObject({ status: "cancelled" });
  });

  it("starts over when Google expires the sync token, and does nothing until the calendar scope is granted", async () => {
    const { google, sync, store } = setup();
    store.create({ title: "Cena", startUtc: "2026-12-19T23:00:00.000Z", timezone: ZONE }, NOW);
    await sync.runOnce(NOW);
    google.expireToken = true;
    google.edit({ id: "phone-2", status: "confirmed", summary: "Turno médico", start: { dateTime: "2026-12-22T12:00:00Z" }, end: { dateTime: "2026-12-22T12:30:00Z" } });
    await sync.runOnce(later(1));
    expect(store.occurrences("2026-12-22T00:00:00.000Z", "2026-12-23T00:00:00.000Z", 10).occurrences.map((occurrence) => occurrence.event.title)).toEqual(["Turno médico"]);

    const idle = setup(false);
    idle.store.create({ title: "Nada", startUtc: "2026-12-19T23:00:00.000Z", timezone: ZONE }, NOW);
    await idle.sync.runOnce(NOW);
    expect(idle.google.calendars.size).toBe(0);
  });
});
