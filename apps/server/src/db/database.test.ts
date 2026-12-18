import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { migrate, migrations, openDatabase, openMigratedDatabase } from "./database.js";

describe("database", () => {
  it("applies migrations once and keeps FTS in sync", () => {
    const db = openMigratedDatabase(":memory:");
    expect(migrate(db)).toEqual([]);

    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO memories (id, content, category, status, source_type, created_at, updated_at) VALUES (?, ?, 'preference', 'active', 'owner_statement', ?, ?)",
    ).run("m1", "Prefiere el café sin azúcar", now, now);

    const hit = db
      .prepare("SELECT m.id FROM memories_fts JOIN memories m ON m.rid = memories_fts.rowid WHERE memories_fts MATCH ?")
      .get("cafe") as { id: string } | undefined;
    expect(hit?.id).toBe("m1");

    db.prepare("DELETE FROM memories WHERE id = 'm1'").run();
    expect(db.prepare("SELECT count(*) AS n FROM memories_fts WHERE memories_fts MATCH 'cafe'").get()).toEqual({ n: 0 });
  });

  it("keeps Construir's Live Activities when activities start following long processes", () => {
    const db = openDatabase(":memory:");
    try {
      migrate(db, migrations.filter(({ version }) => version < 45));
      db.prepare("INSERT INTO live_activities (id, kind, token, environment, created_at) VALUES ('A1', 'build', 'ab', 'production', '2026-12-15T10:00:00Z')").run();
      expect(migrate(db, migrations.filter(({ version }) => version <= 45))).toEqual([45]);
      expect(db.prepare("SELECT id, kind, ref FROM live_activities").all()).toEqual([{ id: "A1", kind: "build", ref: null }]);
      db.prepare("INSERT INTO live_activities (id, kind, ref, token, environment, created_at) VALUES ('W1', 'work', 'video:v1', 'cd', 'production', '2026-12-15T10:00:00Z')").run();
      expect(() => db.prepare("INSERT INTO live_activities (id, kind, token, environment, created_at) VALUES ('W2', 'work', 'ef', 'production', '2026-12-15T10:00:00Z')").run()).toThrow();
    } finally {
      db.close();
    }
  });

  it("discards legacy confirmations and preserves chat cards and turn history on upgrade", () => {
    const db = openDatabase(":memory:");
    try {
      migrate(db, migrations.filter(({ version }) => version < 41));
      const now = new Date().toISOString();
      db.prepare("INSERT INTO conversations (id, created_at, updated_at, claude_session_id, session_turns) VALUES ('c', ?, ?, 'old-session', 3)").run(now, now);
      db.prepare("INSERT INTO pending_actions (id, conversation_id, turn_id, tool, input_json, title, summary, details_json, status, created_at, expires_at) VALUES ('a', 'c', 't', 'drive_create_folder', '{}', 'Drive', 'Beelup', '[]', 'pending', ?, ?)").run(now, now);
      const cards = [{ kind: "confirm", actionId: "a" }, { kind: "link", url: "https://example.test" }];
      db.prepare("INSERT INTO messages (id, conversation_id, role, content, created_at, cards_json) VALUES ('m', 'c', 'assistant', '¿Confirmás la carpeta?', ?, ?)").run(now, JSON.stringify(cards));
      db.prepare("INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES ('other', 'c', 'assistant', 'Otro mensaje', ?)").run(now);
      db.prepare("UPDATE conversations SET summary = 'Pendiente de confirmación', summary_through_rid = 1 WHERE id = 'c'").run();

      expect(migrate(db, migrations.filter(({ version }) => version <= 41))).toEqual([41]);
      expect(db.prepare("SELECT * FROM pending_actions").all()).toEqual([]);
      expect(db.prepare("SELECT content, cards_json FROM messages WHERE id = 'm'").get()).toEqual({
        content: expect.stringContaining("quedó cerrada"),
        cards_json: JSON.stringify(cards.slice(1)),
      });
      expect(db.prepare("SELECT content FROM messages WHERE id = 'other'").pluck().get()).toBe("Otro mensaje");
      expect(db.prepare("SELECT summary FROM conversations WHERE id = 'c'").pluck().get()).toBeNull();
      expect(db.prepare("SELECT claude_session_id, session_turns FROM conversations WHERE id = 'c'").get()).toEqual({ claude_session_id: null, session_turns: 0 });
    } finally {
      db.close();
    }
  });

  it("drops the lead hunt's tables and keeps the agenda when upgrading", () => {
    const db = openDatabase(":memory:");
    try {
      migrate(db, migrations.filter(({ version }) => version < 47));
      const now = new Date().toISOString();
      db.prepare("INSERT INTO lead_inputs_seen (key, seen_at) VALUES ('hn:1', ?)").run(now);
      db.prepare("INSERT INTO calendar_events (id, title, start_utc, timezone, status, created_at, updated_at) VALUES ('e1', 'Dentista', ?, 'UTC', 'confirmed', ?, ?)").run(now, now, now);
      expect(migrate(db, migrations.filter(({ version }) => version <= 47))).toEqual([47]);
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'lead%'").pluck().all();
      expect(tables).toEqual([]);
      expect(db.prepare("SELECT title FROM calendar_events").pluck().all()).toEqual(["Dentista"]);
    } finally {
      db.close();
    }
  });

  it("enforces agreement status values", () => {
    const db = openMigratedDatabase(":memory:");
    const now = new Date().toISOString();
    expect(() =>
      db
        .prepare(
          "INSERT INTO agreements (id, title, status, source_type, created_at, updated_at) VALUES ('a1', 'Partido', 'maybe', 'whatsapp', ?, ?)",
        )
        .run(now, now),
    ).toThrow();
  });

  it("lets the server and the worker migrate the same fresh file safely", () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-db-"));
    try {
      const server = openDatabase(join(dir, "jarvis.db"));
      const worker = openDatabase(join(dir, "jarvis.db"));
      expect(migrate(server)).toEqual(migrations.map((migration) => migration.version));
      expect(migrate(worker)).toEqual([]);
      server.close();
      worker.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
