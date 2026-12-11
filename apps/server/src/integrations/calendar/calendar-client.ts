import type { GmailAccountLabel } from "@jarvis/contracts";
import { z } from "zod";
import type { GoogleAccessTokens } from "../google/access-tokens.js";

const API = "https://www.googleapis.com/calendar/v3";
const TIMEOUT_MS = 30_000;
const PAGE_SIZE = 250;

const EventTime = z.object({ dateTime: z.string().optional(), date: z.string().optional(), timeZone: z.string().optional() });

/** The fields of a Google event JARVIS reads back. */
export const GoogleEvent = z.object({
  id: z.string(),
  status: z.string().optional(),
  summary: z.string().optional(),
  description: z.string().optional(),
  location: z.string().optional(),
  start: EventTime.optional(),
  end: EventTime.optional(),
  recurrence: z.array(z.string()).optional(),
  recurringEventId: z.string().optional(),
  extendedProperties: z.object({ private: z.record(z.string(), z.string()).optional() }).optional(),
});
export type GoogleEvent = z.infer<typeof GoogleEvent>;

const EventPage = z.object({ items: z.array(GoogleEvent).default([]), nextPageToken: z.string().optional(), nextSyncToken: z.string().optional() });

/** What JARVIS writes into a Google event. */
export interface GoogleEventBody {
  summary: string;
  description?: string;
  location?: string;
  start: { dateTime: string; timeZone: string } | { date: string };
  end: { dateTime: string; timeZone: string } | { date: string };
  recurrence?: string[];
  extendedProperties: { private: { jarvisId: string } };
}

export type CalendarFailure = "not_found" | "gone" | "not_connected" | "unavailable" | "rejected";

/** A failed Calendar call. Never carries tokens or response bodies. */
export class CalendarApiError extends Error {
  constructor(readonly reason: CalendarFailure) {
    super(`google calendar ${reason}`);
  }
}

function failure(status: number): CalendarApiError {
  if (status === 404) return new CalendarApiError("not_found");
  if (status === 410) return new CalendarApiError("gone");
  if (status === 401 || status === 403) return new CalendarApiError("not_connected");
  if (status === 429 || status >= 500) return new CalendarApiError("unavailable");
  return new CalendarApiError("rejected");
}

/** The calendars JARVIS created in the owner's Google account and their events. */
export class GoogleCalendarClient {
  constructor(
    private readonly tokens: Pick<GoogleAccessTokens, "get" | "invalidate">,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  /** Whether the calendar still exists (the owner may have deleted it in Google). */
  async exists(label: GmailAccountLabel, calendarId: string): Promise<boolean> {
    try {
      await this.request(label, "GET", `/calendars/${encodeURIComponent(calendarId)}`);
      return true;
    } catch (error) {
      if (error instanceof CalendarApiError && (error.reason === "not_found" || error.reason === "gone")) return false;
      throw error;
    }
  }

  async createCalendar(label: GmailAccountLabel, summary: string, timeZone: string): Promise<string> {
    const response = await this.request(label, "POST", "/calendars", { summary, timeZone });
    return z.object({ id: z.string() }).parse(await response.json()).id;
  }

  async insertEvent(label: GmailAccountLabel, calendarId: string, body: GoogleEventBody): Promise<string> {
    const response = await this.request(label, "POST", `/calendars/${encodeURIComponent(calendarId)}/events`, body);
    return GoogleEvent.parse(await response.json()).id;
  }

  async updateEvent(label: GmailAccountLabel, calendarId: string, eventId: string, body: GoogleEventBody): Promise<void> {
    await this.request(label, "PUT", `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, body);
  }

  /** Deletes an event; one that is already gone counts as deleted. */
  async deleteEvent(label: GmailAccountLabel, calendarId: string, eventId: string): Promise<void> {
    try {
      await this.request(label, "DELETE", `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`);
    } catch (error) {
      if (!(error instanceof CalendarApiError && (error.reason === "not_found" || error.reason === "gone"))) throw error;
    }
  }

  /**
   * Every event changed since `syncToken`, or all of them without one, with the token for next time.
   * A 410 means the token expired: the caller starts over without it.
   */
  async changes(label: GmailAccountLabel, calendarId: string, syncToken: string | undefined): Promise<{ events: GoogleEvent[]; syncToken: string }> {
    const events: GoogleEvent[] = [];
    let pageToken: string | undefined;
    for (;;) {
      const query = new URLSearchParams({ maxResults: String(PAGE_SIZE), ...(syncToken ? { syncToken } : { showDeleted: "true" }), ...(pageToken ? { pageToken } : {}) });
      const response = await this.request(label, "GET", `/calendars/${encodeURIComponent(calendarId)}/events?${query.toString()}`);
      const page = EventPage.parse(await response.json());
      events.push(...page.items);
      if (page.nextPageToken) {
        pageToken = page.nextPageToken;
        continue;
      }
      if (!page.nextSyncToken) throw new CalendarApiError("rejected");
      return { events, syncToken: page.nextSyncToken };
    }
  }

  private async request(label: GmailAccountLabel, method: string, path: string, body?: unknown): Promise<Response> {
    const attempt = async () => {
      const init: RequestInit = {
        method,
        headers: { authorization: `Bearer ${await this.tokens.get(label)}`, ...(body ? { "content-type": "application/json" } : {}) },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        ...(body ? { body: JSON.stringify(body) } : {}),
      };
      try {
        return await this.fetchFn(`${API}${path}`, init);
      } catch {
        throw new CalendarApiError("unavailable");
      }
    };
    let response = await attempt();
    if (response.status === 401) {
      this.tokens.invalidate(label);
      response = await attempt();
    }
    if (!response.ok) throw failure(response.status);
    return response;
  }
}
