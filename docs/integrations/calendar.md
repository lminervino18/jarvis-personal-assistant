# Google Calendar

JARVIS's agenda (`calendar_events`) stays the source of truth. A «JARVIS» calendar in the owner's personal Google account mirrors it both ways, so the agenda shows on the phone, the watch and Google Calendar, and edits made there come back.

## Access

- Scope `https://www.googleapis.com/auth/calendar.app.created`, requested with the rest of the Google scopes. It lets JARVIS create its own calendars and manage their events; it cannot see the owner's other calendars.
- Only the `personal` account syncs. Accounts connected before the scope existed show the calendar as disconnected until the owner reconnects Google from Configuración.
- The Google Calendar API must be enabled in the Google Cloud project that owns the OAuth client.

## Sync (`agenda/google-calendar-sync.ts`)

Runs in the server every minute while the personal account has the scope.

1. **Calendar.** Created once and kept in `sync_cursors` (`google_calendar:id`). If the owner deletes it in Google, a new one is created and every event is sent again.
2. **Push.** Events changed since they were last sent (`updated_at > google_synced_at`) go to Google: new ones are inserted, edited ones replaced, cancelled ones deleted. Past one-off events older than 30 days are not sent. Each Google event carries the JARVIS id in a private extended property.
3. **Pull.** Incremental changes with Google's sync token (`google_calendar:sync_token`); an expired token (410) starts a full read again. Events created on the phone are added, edits replace the fields, deletions cancel.
4. **Conflicts.** A JARVIS edit not yet sent wins over a Google edit made meanwhile.

## Limits

- Changes to a single occurrence of a repeating event made in Google stay in Google only.
- Repeat rules outside JARVIS's supported subset (`agenda/recurrence.ts`) are not brought back.
- All-day ends are exclusive in both places.
