import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CompletionRequest } from "@jarvis/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { CalendarStore } from "../agenda/calendar-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { addressOf, LeadReplies } from "./lead-replies.js";
import type { GmailReader } from "./lead-sources.js";
import { LeadStore } from "./lead-store.js";
import { WorkBoard } from "./work-board.js";

const MEET = "https://meet.google.com/abc-defg-hij";
const PROFILE = "Lorenzo Minervino. Landing USD 300 en 5 días. Portfolio: https://lminervino18.com";
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const at = (iso: string) => new Date(iso);

interface Mail { id: string; from: string; date: string; body: string }
interface Sent { label: string; to: string[]; subject: string; body: string; threadId?: string; inReplyTo?: string }

function setup(decide: (prompt: string, call: number) => object | string) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-replies-"));
  dirs.push(dir);
  const profilePath = join(dir, "profile.md");
  const settingsPath = join(dir, "settings.json");
  writeFileSync(profilePath, PROFILE);
  writeFileSync(settingsPath, JSON.stringify({ applyFrom: "owner@example.com", meetUrl: MEET }));
  const db = openMigratedDatabase(":memory:");
  const store = new LeadStore(db);
  const calendar = new CalendarStore(db);
  const board = new WorkBoard({ store, calendar, settingsPath, timezone: "America/Argentina/Buenos_Aires" });
  const inbox: Mail[] = [];
  const sent: Sent[] = [];
  const chat: string[] = [];
  const calls: CompletionRequest[] = [];
  const gmail = {
    search: async () => ({ items: inbox.map((mail) => ({ messageId: mail.id, threadId: "t1", from: mail.from, to: "owner@example.com", subject: "Re: HN application", date: mail.date, snippet: "", labels: [], account: "personal", accountEmail: "owner@example.com" })), unavailable: [] }),
    getThread: async () => ({
      account: "personal",
      accountEmail: "owner@example.com",
      omittedOlder: 0,
      messages: inbox.map((mail) => ({ messageId: mail.id, threadId: "t1", headerId: `<${mail.id}@acme.io>`, from: mail.from, to: "", subject: "Re: HN application", date: mail.date, snippet: "", labels: [], body: mail.body, bodyTruncated: false, attachments: [] })),
    }),
    send: async (label: string, mail: Omit<Sent, "label">) => {
      sent.push({ label, ...mail });
      return { id: "s", threadId: "t1", from: "owner@example.com" };
    },
    emailFor: (label: string) => (label === "personal" ? "owner@example.com" : undefined),
  } as unknown as GmailReader;
  const replies = new LeadReplies({
    store,
    board,
    gmail,
    complete: async (request) => {
      calls.push(request);
      const answer = decide(request.prompt, calls.length);
      return typeof answer === "string" ? answer : JSON.stringify(answer);
    },
    outbox: { enqueue: (entry) => { if (entry.kind === "chat_message") chat.push((entry.payload as { text: string }).text); return true; } },
    profilePath,
    settingsPath,
    timezone: "America/Argentina/Buenos_Aires",
    log: { info: () => {}, warn: () => {} },
  });
  const lead = store.add({ source: "hn", kind: "job", dedupeKey: "hn:4", url: null, title: "Acme landing", summary: "s", details: "We need a landing page.", budget: null, language: "en", score: 80, reason: "r", contactEmail: "jobs@acme.io" }, at("2026-12-08T10:00:00Z"))!;
  store.propose(lead.id, "Hi! I can build it in 5 days.", at("2026-12-08T13:00:00Z"));
  store.reserveEmail(lead.id, at("2026-12-08T13:00:00Z"));
  const write = (id: string, date: string, body = "Sounds good, what would it cost?") => inbox.push({ id, from: "Ana <Jobs@Acme.io>", date, body });
  return { replies, store, calendar, lead, inbox, sent, chat, calls, write };
}

const reply = (fields: object = {}) => ({ action: "reply", outcome: "none", body: "Hi Ana, it is USD 300 and takes 5 days. Lorenzo", meetingAt: null, amountUsd: null, ownerTask: null, note: "Le pasé precio y plazo.", ...fields });

describe("LeadReplies", () => {
  it("answers a client once, in the same conversation, from the configured account, and keeps the owner posted", async () => {
    const env = setup(() => reply({ ownerTask: "firmar el contrato que mandó" }));
    env.write("m1", "2026-12-09T10:00:00-03:00");

    await env.replies.tick(at("2026-12-09T13:05:00Z"));
    await env.replies.tick(at("2026-12-09T13:07:00Z"));

    expect(env.sent).toEqual([{ label: "personal", to: ["jobs@acme.io"], subject: "Re: HN application", body: expect.stringContaining("USD 300"), threadId: "t1", inReplyTo: "<m1@acme.io>" }]);
    expect(env.calls[0]?.prompt).toContain("Sounds good, what would it cost?");
    expect(env.calls[0]?.prompt).toContain("Hi! I can build it in 5 days.");
    expect(env.chat).toEqual(["Le respondí a Acme landing (acme.io): Le pasé precio y plazo. Te toca: firmar el contrato que mandó"]);
    expect(env.store.get(env.lead.id)).toMatchObject({ autoReplies: 1, repliedAt: "2026-12-09T13:05:00.000Z", ownerNeededAt: null });

    env.write("m2", "2026-12-09T10:30:00-03:00", "Great, and when could you start?");
    await env.replies.tick(at("2026-12-09T13:35:00Z"));
    expect(env.sent).toHaveLength(2);
  });

  it("books a call in a free evening slot with the fixed Meet and moves the card to the meeting column", async () => {
    let offered = "";
    const env = setup((_prompt, call) => {
      if (call === 1) {
        offered = env.calls[0]!.system!.match(/^- (\S+Z) · /m)![1]!;
        return reply({ outcome: "meeting", meetingAt: offered, body: "Thursday at 18:00 Argentina time works. Lorenzo", note: "Agendamos." });
      }
      return reply();
    });
    env.write("m1", "2026-12-09T10:00:00-03:00", "Can we talk on Thursday?");

    await env.replies.tick(at("2026-12-09T13:05:00Z"));

    expect(env.sent[0]?.body).toContain(MEET);
    const lead = env.store.get(env.lead.id)!;
    expect(lead.status).toBe("meeting");
    expect(env.calendar.get(lead.meetingEventId as string)).toMatchObject({ startUtc: offered, location: MEET });
    expect(env.chat[0]).toMatch(/^Agendé una llamada con Acme landing el .+, con tu Meet: Agendamos\.$/);
  });

  it("closes the deal, records the amount and keeps answering once it is in production", async () => {
    const env = setup(() => reply({ outcome: "won", amountUsd: 300, body: "Great, I start tomorrow. Lorenzo", note: "Aceptó la landing." }));
    env.write("m1", "2026-12-09T10:00:00-03:00", "Deal, let's do it.");

    await env.replies.tick(at("2026-12-09T13:05:00Z"));

    expect(env.store.get(env.lead.id)).toMatchObject({ status: "building", amountUsd: 300, ownerNeededAt: null });
    expect(env.chat).toEqual(["Cerré el trato con Acme landing por USD 300: Aceptó la landing. Lo pasé a En producción."]);
    expect(env.store.conversations(at("2026-12-01T00:00:00Z")).map((lead) => lead.id)).toEqual([env.lead.id]);
  });

  it("hands the conversation over without sending when the answer is not in the profile, carries a foreign link or picks a busy slot", async () => {
    for (const decision of [
      { action: "owner", outcome: "none", body: null, note: "Pide referencias que no tengo." },
      reply({ body: "See my CV at https://evil.example.com/cv" }),
      reply({ outcome: "meeting", meetingAt: "2026-12-09T03:00:00.000Z" }),
    ]) {
      const env = setup(() => decision);
      env.write("m1", "2026-12-09T10:00:00-03:00");

      await env.replies.tick(at("2026-12-09T13:05:00Z"));
      env.write("m2", "2026-12-09T11:00:00-03:00");
      await env.replies.tick(at("2026-12-09T14:05:00Z"));

      expect(env.sent).toEqual([]);
      expect(env.calls).toHaveLength(1);
      expect(env.store.get(env.lead.id)?.ownerNeededAt).toBe("2026-12-09T13:05:00.000Z");
      expect(env.chat[0]).toMatch(/^Te necesito con Acme landing: .+ Respondele vos desde tu Gmail; yo ya no le contesto\.$/);
    }
  });

  it("stays quiet on an automatic answer and moves a rejection to lost", async () => {
    const env = setup((prompt) => (prompt.includes("someone else") ? { action: "silent", outcome: "lost", note: "Eligieron a otro." } : { action: "silent", outcome: "none", note: "Fuera de oficina." }));
    env.write("m1", "2026-12-09T10:00:00-03:00", "I am out of office until Monday.");
    await env.replies.tick(at("2026-12-09T13:05:00Z"));
    expect(env.store.get(env.lead.id)?.status).toBe("sent");

    env.write("m2", "2026-12-09T11:00:00-03:00", "We went with someone else, thanks.");
    await env.replies.tick(at("2026-12-09T14:05:00Z"));

    expect(env.sent).toEqual([]);
    expect(env.store.get(env.lead.id)?.status).toBe("lost");
    expect(env.chat).toEqual(["Acme landing dijo que no: Eligieron a otro. Lo pasé a Perdido."]);
  });

  it("tries a failed answer again and hands it over after three failures", async () => {
    const env = setup(() => "not json");
    env.write("m1", "2026-12-09T10:00:00-03:00");

    for (const minute of ["05", "07", "09", "11"]) await env.replies.tick(at(`2026-12-09T13:${minute}:00Z`));

    expect(env.calls).toHaveLength(3);
    expect(env.store.get(env.lead.id)?.ownerNeededAt).toBe("2026-12-09T13:09:00.000Z");
    expect(env.chat).toEqual(["Te necesito con Acme landing: no pude armar la respuesta después de varios intentos. Respondele vos desde tu Gmail; yo ya no le contesto."]);
  });

  it("ignores mail older than the application and mail from other senders", async () => {
    const env = setup(() => reply());
    env.write("m0", "2026-12-08T09:00:00-03:00");
    env.inbox.push({ id: "x", from: "Other <x@else.io>", date: "2026-12-09T10:00:00-03:00", body: "hi" });

    await env.replies.tick(at("2026-12-09T13:05:00Z"));

    expect(env.calls).toEqual([]);
  });

  it("reads the bare address of a From header", () => {
    expect(addressOf("Ana <Jobs@Acme.io>")).toBe("jobs@acme.io");
    expect(addressOf(" jobs@acme.io ")).toBe("jobs@acme.io");
  });
});
