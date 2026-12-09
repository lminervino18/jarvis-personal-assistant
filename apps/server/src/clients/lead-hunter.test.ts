import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CompletionRequest } from "@jarvis/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { contactEmail, LeadHunter, linksAllowed, safeLink } from "./lead-hunter.js";
import { platformOf, type GmailReader } from "./lead-sources.js";
import { LeadStore } from "./lead-store.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

interface Mail { id: string; from: string; subject: string; body: string }
interface Reply { from: string; date: string }
interface SentMail { label: string; to: string[]; subject: string; body: string }

function fakeGmail(mails: Mail[], replies: Reply[] = [], failSend: (to: string) => boolean = () => false) {
  const threadsRead: string[] = [];
  const sentMails: SentMail[] = [];
  const summary = (id: string, from: string, subject: string, date: string) => ({ messageId: id, threadId: `t-${id}`, from, to: "owner@example.com", subject, date, snippet: "", labels: [], account: "personal" as const, accountEmail: "owner@example.com" });
  const gmail = {
    search: async (_account: string, query: string) => ({
      items: query.includes("upwork.com") ? mails.map((mail) => summary(mail.id, mail.from, mail.subject, "")) : replies.map((reply, index) => summary(`r${index}`, reply.from, "Re: hi", reply.date)),
      unavailable: [],
    }),
    getThread: async (_label: string, threadId: string) => {
      threadsRead.push(threadId);
      const mail = mails.find((item) => `t-${item.id}` === threadId) as Mail;
      return { account: "personal", accountEmail: "owner@example.com", omittedOlder: 0, messages: [{ messageId: mail.id, threadId, from: mail.from, to: "", subject: mail.subject, date: "", snippet: "", labels: [], body: mail.body, bodyTruncated: false, attachments: [] }] };
    },
    send: async (label: string, mail: { to: string[]; subject: string; body: string }) => {
      if (failSend(mail.to[0] as string)) throw new Error("gmail down");
      sentMails.push({ label, ...mail });
      return { id: "m", threadId: "t", from: "owner@example.com" };
    },
    emailFor: (label: string) => (label === "personal" ? "Owner@example.com" : undefined),
  } as unknown as GmailReader;
  return { gmail, threadsRead, sentMails };
}

type Post = { id: number; text: string; created_at: string };

const hnFetch = (freelancer: Post[], hiring: Post[] = []) =>
  (async (url: string | URL | Request) => {
    const href = decodeURIComponent(String(url));
    if (href.includes('"Seeking freelancer"')) {
      return new Response(JSON.stringify({ hits: [
        { objectID: "899", title: "Ask HN: Freelancer? Seeking freelancer? (December 2026)", created_at: "2026-12-03T16:00:00Z", num_comments: 2 },
        { objectID: "900", title: "Ask HN: Freelancer? Seeking freelancer? (December 2026)", created_at: "2026-12-01T16:00:00Z", num_comments: 20 },
        { objectID: "800", title: "Ask HN: Freelancer? Seeking freelancer? (November 2026)", created_at: "2026-11-01T16:00:00Z", num_comments: 30 },
      ] }));
    }
    if (href.includes('"Who is hiring"')) return new Response(JSON.stringify({ hits: [{ objectID: "910", title: "Ask HN: Who is hiring? (December 2026)", created_at: "2026-12-01T16:00:00Z", num_comments: 190 }] }));
    if (href.endsWith("/items/900")) return new Response(JSON.stringify({ id: 900, children: freelancer }));
    if (href.endsWith("/items/910")) return new Response(JSON.stringify({ id: 910, children: hiring }));
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

type Item = { input: string; kind: string; title: string; url: string | null; budget: string | null; summary: string; details: string; language: string; score: number; reason: string; email?: string | null };

const PROFILE = "Lorenzo Minervino, ingeniero en informática recibido. USD 25/h, mínimo USD 200. Portfolio: https://lminervino18.com. GitHub: https://github.com/lminervino18";

function setup(options: { mails?: Mail[]; posts?: Post[]; hiring?: Post[]; items?: (prompt: string) => Item[]; proposal?: (prompt: string) => string; profile?: boolean; replies?: Reply[]; failSend?: (to: string) => boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-leads-"));
  dirs.push(dir);
  const profilePath = join(dir, "profile.md");
  if (options.profile !== false) writeFileSync(profilePath, PROFILE);
  const settingsPath = join(dir, "settings.json");
  writeFileSync(settingsPath, JSON.stringify({ applyFrom: "owner@example.com" }));
  const store = new LeadStore(openMigratedDatabase(":memory:"));
  const calls: CompletionRequest[] = [];
  const sent: { kind: string; dedupeKey: string; payload: { text?: string; cards?: { kind: string; title?: string; text?: string; url?: string }[]; body?: string; url?: string } }[] = [];
  const { gmail, threadsRead, sentMails } = fakeGmail(options.mails ?? [], options.replies, options.failSend);
  const hunter = new LeadHunter({
    store,
    gmail,
    fetch: hnFetch(options.posts ?? [], options.hiring ?? []),
    complete: async (request) => {
      calls.push(request);
      if (request.role === "fast") return JSON.stringify({ items: options.items?.(request.prompt) ?? [] });
      return options.proposal?.(request.prompt) ?? "Hi! I can build this landing page in a week.";
    },
    outbox: { enqueue: (entry) => { sent.push(entry as never); return true; } },
    profilePath,
    settingsPath,
    timezone: "America/Argentina/Buenos_Aires",
    log: { info: () => {}, warn: () => {} },
  });
  return { hunter, store, calls, sent, threadsRead, sentMails };
}

const job = (input: string, title: string, score: number, url: string | null = null): Item => ({ input, kind: "job", title, url, budget: "USD 400", summary: "Piden una landing.", details: "We need a landing page for our bakery.", language: "en", score, reason: "Encaja." });
const at = (iso: string) => new Date(iso);

describe("LeadHunter", () => {
  it("reads the platforms' mails and Hacker News once, keeps account mails from the model and alerts at once on an invitation", async () => {
    const env = setup({
      mails: [
        { id: "m1", from: "Upwork <donotreply@upwork.com>", subject: "New jobs for you", body: "Landing page for a bakery https://www.upwork.com/jobs/~01abc" },
        { id: "m2", from: "Upwork <donotreply@upwork.com>", subject: "Your verification code", body: "123456" },
        { id: "m3", from: "Contra <hello@contra.com>", subject: "You were invited", body: "A client invited you" },
        { id: "m4", from: "Friend <friend@example.com>", subject: "Hola", body: "nada" },
      ],
      posts: [
        { id: 1, text: "SEEKING FREELANCER | Remote | React dashboard", created_at: "2026-12-08T10:00:00Z" },
        { id: 2, text: "SEEKING WORK | me", created_at: "2026-12-08T10:00:00Z" },
        { id: 3, text: "SEEKING FREELANCER | old", created_at: "2026-11-01T10:00:00Z" },
      ],
      hiring: [
        { id: 4, text: "Acme | Full Stack (React) | REMOTE | Contract, 10-20 h&#x2F;week<p>We need help.", created_at: "2026-12-02T10:00:00Z" },
        { id: 5, text: "Big Co | Staff Engineer | REMOTE | Full-time<p>Contract work later", created_at: "2026-12-02T10:00:00Z" },
        { id: 6, text: "Shop | Contract developer | Onsite NYC", created_at: "2026-12-02T10:00:00Z" },
      ],
      items: (prompt) => [
        ...(prompt.includes("gmail:m1") ? [job("gmail:m1", "Bakery landing", 82, "https://www.upwork.com/jobs/~01abc?utm=x")] : []),
        ...(prompt.includes("gmail:m3") ? [{ ...job("gmail:m3", "Dashboard invite", 100), kind: "invitation" }] : []),
        ...(prompt.includes("hn:1") ? [job("hn:1", "React dashboard", 70, "https://evil.example.com/phish")] : []),
        ...(prompt.includes("hn:4") ? [job("hn:4", "Acme full stack", 65, null)] : []),
      ],
    });

    await env.hunter.tick(at("2026-12-09T12:00:00Z"));

    const fast = env.calls.filter((call) => call.role === "fast");
    const read = fast.map((call) => call.prompt).join();
    expect(read).toContain('key="hn:1"');
    expect(read).toContain("Acme | Full Stack (React) | REMOTE | Contract, 10-20 h/week");
    expect(read).not.toMatch(/gmail:m2|gmail:m4|hn:2|hn:3|hn:5|hn:6/);
    expect(env.threadsRead).toEqual(["t-m1", "t-m3"]);
    expect(env.store.pendingJobs(at("2026-12-01T00:00:00Z")).map((lead) => [lead.title, lead.url])).toEqual([
      ["Bakery landing", "https://www.upwork.com/jobs/~01abc?utm=x"],
      ["React dashboard", "https://news.ycombinator.com/item?id=1"],
      ["Acme full stack", "https://news.ycombinator.com/item?id=4"],
    ]);
    expect(env.sent.map((entry) => entry.kind)).toEqual(["chat_message", "push"]);
    expect(env.sent[0]?.payload.text).toMatch(/^Te invitaron en Contra: Dashboard invite/);

    await env.hunter.tick(at("2026-12-09T13:05:00Z"));
    expect(env.calls.filter((call) => call.role === "fast")).toHaveLength(fast.length);
  });

  it("writes proposals for the best requests at 19:00 and leaves them in the chat with a notification, once a day", async () => {
    const env = setup({
      mails: [{ id: "m1", from: "jobs@workana.com", subject: "Proyectos", body: "varios" }],
      items: () => [job("gmail:m1", "Landing", 90, "https://www.workana.com/job/landing"), job("gmail:m1", "App", 75, "https://www.workana.com/job/app"), job("gmail:m1", "Logo", 30, "https://www.workana.com/job/logo")],
    });
    await env.hunter.tick(at("2026-12-09T21:00:00Z"));
    expect(env.sent).toEqual([]);

    await env.hunter.tick(at("2026-12-09T22:00:00Z"));

    expect(env.calls.filter((call) => call.role === "completion")).toHaveLength(2);
    expect(env.calls.find((call) => call.role === "completion")?.prompt).toContain("We need a landing page for our bakery.");
    const chat = env.sent.find((entry) => entry.kind === "chat_message");
    expect(chat?.payload.text).toMatch(/^Pedidos de hoy: te dejé 2 propuestas listas \(de 3 pedidos nuevos\)/);
    expect(chat?.payload.cards?.map((card) => card.kind)).toEqual(["link", "document", "link", "document"]);
    expect(chat?.payload.cards?.[1]).toMatchObject({ title: "Propuesta 1 · Landing", text: "Hi! I can build this landing page in a week." });
    expect(env.sent.find((entry) => entry.kind === "push")?.payload).toMatchObject({ body: "Clientes: 2 propuestas listas para mandar", url: "/trabajo" });
    expect(env.store.pendingJobs(at("2026-12-01T00:00:00Z"))).toEqual([]);

    await env.hunter.tick(at("2026-12-09T23:30:00Z"));
    expect(env.sent.filter((entry) => entry.kind === "chat_message")).toHaveLength(1);
  });

  it("keeps the requests and tries the digest again later when a proposal fails", async () => {
    let fail = true;
    const env = setup({
      mails: [{ id: "m1", from: "jobs@workana.com", subject: "Proyectos", body: "uno" }],
      items: () => [job("gmail:m1", "Landing", 90, "https://www.workana.com/job/landing")],
      proposal: () => { if (fail) throw new Error("quota"); return "Hola, lo armo."; },
    });
    await env.hunter.tick(at("2026-12-09T22:00:00Z"));
    expect(env.sent).toEqual([]);
    expect(env.store.pendingJobs(at("2026-12-01T00:00:00Z"))).toHaveLength(1);

    fail = false;
    await env.hunter.tick(at("2026-12-09T22:10:00Z"));
    expect(env.sent).toEqual([]);
    await env.hunter.tick(at("2026-12-09T22:31:00Z"));
    expect(env.sent.find((entry) => entry.kind === "chat_message")?.payload.cards?.[1]).toMatchObject({ text: "Hola, lo armo." });
  });

  it("says so at 19:00 when nothing fits, without a notification", async () => {
    const env = setup();
    await env.hunter.tick(at("2026-12-09T22:00:00Z"));
    expect(env.sent).toMatchObject([{ kind: "chat_message", payload: { text: "Hoy no llegaron pedidos nuevos. Mañana sigo buscando." } }]);
  });

  it("forgets inputs read a month ago and requests left out three months ago", () => {
    const env = setup();
    env.store.markSeen(["gmail:old"], at("2026-10-01T00:00:00Z"));
    env.store.markSeen(["gmail:new"], at("2026-12-01T00:00:00Z"));
    env.store.prune(at("2026-12-09T00:00:00Z"));
    expect([...env.store.unseen(["gmail:old", "gmail:new"])]).toEqual(["gmail:old"]);
  });

  it("does nothing without the owner's profile", async () => {
    const env = setup({ profile: false, mails: [{ id: "m1", from: "jobs@workana.com", subject: "Proyectos", body: "uno" }] });
    await env.hunter.tick(at("2026-12-09T22:00:00Z"));
    expect(env.calls).toEqual([]);
    expect(env.sent).toEqual([]);
  });
});

describe("LeadHunter applications by mail", () => {
  const hiring = (id: number, contact: string): Post => ({ id, text: `Acme ${id} | Full Stack (React) | REMOTE | Contract<p>Email ${contact} with HN in the subject.`, created_at: "2026-12-08T10:00:00Z" });
  const mailJob = (id: number, email: string, score = 80): Item => ({ ...job(`hn:${id}`, `Acme ${id} full stack`, score), email });
  const mail = (body: string) => JSON.stringify({ subject: "HN: React contract", body });

  it("emails a request that asks for applications by mail once, from the configured account, and moves it to sent", async () => {
    const env = setup({
      hiring: [hiring(4, "jobs@acme.io")],
      items: (prompt) => (prompt.includes("hn:4") ? [mailJob(4, "jobs@acme.io")] : []),
      proposal: () => mail("Hi! I can start this week.\n\nLorenzo Minervino\nhttps://lminervino18.com\nhttps://github.com/lminervino18."),
    });

    await env.hunter.tick(at("2026-12-09T22:00:00Z"));

    expect(env.sentMails).toEqual([{ label: "personal", to: ["jobs@acme.io"], subject: "HN: React contract", body: expect.stringContaining("I can start this week") }]);
    expect(env.calls.find((call) => call.role === "completion")?.system).toContain('{"subject":"...","body":"..."}');
    const lead = env.store.board(at("2026-12-01T00:00:00Z"))[0];
    expect(lead).toMatchObject({ status: "sent", contactEmail: "jobs@acme.io", proposal: expect.stringContaining("I can start this week") });
    const chat = env.sent.find((entry) => entry.kind === "chat_message");
    expect(chat?.payload.text).toMatch(/^Pedidos de hoy: mandé 1 postulación por mail \(de 1 pedidos nuevos\)/);
    expect(chat?.payload.text).toContain("mail enviado a acme.io");
    expect(chat?.payload.text).not.toContain("Copiar y abrir");
    expect(env.sent.find((entry) => entry.kind === "push")?.payload.body).toBe("Clientes: 1 mail enviado");

    await env.hunter.tick(at("2026-12-10T22:00:00Z"));
    expect(env.sentMails).toHaveLength(1);
  });

  it("leaves an application as a proposal when its mail carries a foreign link or cannot go out", async () => {
    const env = setup({
      hiring: [hiring(4, "jobs@acme.io"), hiring(5, "hiring@beta.dev")],
      items: (prompt) => [...(prompt.includes("hn:4") ? [mailJob(4, "jobs@acme.io", 90)] : []), ...(prompt.includes("hn:5") ? [mailJob(5, "hiring@beta.dev", 80)] : [])],
      proposal: (prompt) => mail(prompt.includes("Acme 4") ? "See https://evil.example.com/cv" : "Hi, see https://lminervino18.com/projects"),
      failSend: (to) => to === "hiring@beta.dev",
    });

    await env.hunter.tick(at("2026-12-09T22:00:00Z"));

    expect(env.sentMails).toEqual([]);
    expect(env.store.board(at("2026-12-01T00:00:00Z")).map((lead) => [lead.status, lead.emailedAt])).toEqual([["proposed", null], ["proposed", null]]);
    const text = env.sent.find((entry) => entry.kind === "chat_message")?.payload.text;
    expect(text).toMatch(/^Pedidos de hoy: te dejé 2 propuestas listas/);
    expect(text).toContain("No pude mandar el mail de la 1, la 2: quedó como propuesta para que la mandes vos.");
  });

  it("tells the owner once when someone it emailed writes back", async () => {
    const env = setup({ replies: [{ from: "Ana <Jobs@Acme.io>", date: "2026-12-09T13:00:00-03:00" }, { from: "Other <x@y.com>", date: "2026-12-09T13:00:00-03:00" }] });
    const lead = env.store.add({ source: "hn", kind: "job", dedupeKey: "hn:4", url: null, title: "Acme full stack", summary: "s", details: "d", budget: null, language: "en", score: 80, reason: "r", contactEmail: "jobs@acme.io" }, at("2026-12-08T10:00:00Z"))!;
    env.store.reserveEmail(lead.id, at("2026-12-08T22:00:00Z"));

    await env.hunter.tick(at("2026-12-09T17:00:00Z"));
    await env.hunter.tick(at("2026-12-09T18:05:00Z"));

    expect(env.sent.filter((entry) => entry.kind === "chat_message").map((entry) => entry.payload.text)).toEqual(["Te respondió por mail: Acme full stack. Miralo en tu Gmail."]);
    expect(env.store.get(lead.id)?.repliedAt).toBe("2026-12-09T17:00:00.000Z");
  });
});

describe("application mail checks", () => {
  const post = (text: string, source = "hn") => ({ key: "hn:1", source, text });

  it("keeps an address only when the post itself gives it", () => {
    expect(contactEmail("Jobs@Acme.io", post("Email jobs@acme.io"))).toBe("jobs@acme.io");
    expect(contactEmail("jobs@acme.io", post("write to jobs [at] acme [dot] io"))).toBe("jobs@acme.io");
    expect(contactEmail("me@evil.com", post("Email jobs@acme.io"))).toBeNull();
    expect(contactEmail("jobs@acme.io", post("Email jobs@acme.io", "upwork"))).toBeNull();
    expect(contactEmail("not an email", post("not an email"))).toBeNull();
  });

  it("lets through only the profile's links", () => {
    expect(linksAllowed("See https://lminervino18.com and https://github.com/lminervino18/jarvis-personal-assistant.", PROFILE)).toBe(true);
    expect(linksAllowed("No links at all", PROFILE)).toBe(true);
    expect(linksAllowed("See https://lminervino18.com.evil.io", PROFILE)).toBe(false);
    expect(linksAllowed("See https://github.com/someone-else", PROFILE)).toBe(false);
  });
});

describe("lead sources", () => {
  it("knows each platform by the sender's domain", () => {
    expect(platformOf("Upwork <donotreply@upwork.com>")).toBe("upwork");
    expect(platformOf("jobs-noreply@linkedin.com")).toBe("linkedin");
    expect(platformOf("x@mail.workana.com")).toBe("workana");
    expect(platformOf("x@notupwork.com")).toBeUndefined();
  });

  it("keeps only https links to the platform a request came from", () => {
    expect(safeLink("https://www.upwork.com/jobs/~01", "upwork")).toBe("https://www.upwork.com/jobs/~01");
    expect(safeLink("https://upwork.com.evil.io/jobs", "upwork")).toBeNull();
    expect(safeLink("http://www.upwork.com/jobs", "upwork")).toBeNull();
    expect(safeLink("javascript:alert(1)", "hn")).toBeNull();
  });
});
