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
interface SentMail { label: string; to: string[]; subject: string; body: string }

function fakeGmail(mails: Mail[], failSend: (to: string) => boolean = () => false) {
  const threadsRead: string[] = [];
  const sentMails: SentMail[] = [];
  const summary = (id: string, from: string, subject: string, date: string) => ({ messageId: id, threadId: `t-${id}`, from, to: "owner@example.com", subject, date, snippet: "", labels: [], account: "personal" as const, accountEmail: "owner@example.com" });
  const gmail = {
    search: async (_account: string, query: string) => ({
      items: query.includes("upwork.com") ? mails.map((mail) => summary(mail.id, mail.from, mail.subject, "")) : [],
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

function setup(options: { mails?: Mail[]; posts?: Post[]; hiring?: Post[]; items?: (prompt: string) => Item[]; proposal?: (prompt: string) => string; profile?: boolean; failSend?: (to: string) => boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-leads-"));
  dirs.push(dir);
  const profilePath = join(dir, "profile.md");
  if (options.profile !== false) writeFileSync(profilePath, PROFILE);
  const settingsPath = join(dir, "settings.json");
  writeFileSync(settingsPath, JSON.stringify({ applyFrom: "owner@example.com" }));
  const store = new LeadStore(openMigratedDatabase(":memory:"));
  const calls: CompletionRequest[] = [];
  const sent: { kind: string; dedupeKey: string; payload: { text?: string; cards?: { kind: string; title?: string; text?: string; url?: string }[]; body?: string; url?: string } }[] = [];
  const { gmail, threadsRead, sentMails } = fakeGmail(options.mails ?? [], options.failSend);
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
  it("reads the platforms' mails and Hacker News's freelancer requests once, keeps account mails and job alerts from the model and alerts at once on an invitation", async () => {
    const env = setup({
      mails: [
        { id: "m1", from: "Upwork <donotreply@upwork.com>", subject: "New jobs for you", body: "Landing page for a bakery https://www.upwork.com/jobs/~01abc" },
        { id: "m2", from: "Upwork <donotreply@upwork.com>", subject: "Your verification code", body: "123456" },
        { id: "m3", from: "Contra <hello@contra.com>", subject: "You were invited", body: "A client invited you" },
        { id: "m4", from: "Friend <friend@example.com>", subject: "Hola", body: "nada" },
        { id: "m5", from: "LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>", subject: "Full Stack Developer at Acme", body: "Apply now" },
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
      ],
    });

    await env.hunter.tick(at("2026-12-09T09:00:00Z"));

    const fast = env.calls.filter((call) => call.role === "fast");
    const read = fast.map((call) => call.prompt).join();
    expect(read).toContain('key="hn:1"');
    expect(read).not.toMatch(/gmail:m2|gmail:m4|gmail:m5|hn:2|hn:3|hn:4|hn:5|hn:6/);
    expect(env.threadsRead).toEqual(["t-m1", "t-m3"]);
    expect(env.store.pendingJobs(at("2026-12-01T00:00:00Z")).map((lead) => [lead.title, lead.url])).toEqual([
      ["Bakery landing", "https://www.upwork.com/jobs/~01abc?utm=x"],
      ["React dashboard", "https://news.ycombinator.com/item?id=1"],
    ]);
    const chats = env.sent.filter((entry) => entry.kind === "chat_message").map((entry) => entry.payload.text);
    expect(chats).toHaveLength(2);
    expect(env.sent.filter((entry) => entry.kind === "push")).toHaveLength(2);
    expect(chats.find((text) => text?.startsWith("Te invitaron en Contra: Dashboard invite"))).toBeDefined();
    expect(chats.find((text) => text?.startsWith("Pedido que vale la pena en Upwork: Bakery landing · USD 400 · 82/100."))).toBeDefined();

    await env.hunter.tick(at("2026-12-09T10:05:00Z"));
    expect(env.calls.filter((call) => call.role === "fast")).toHaveLength(fast.length);
  });

  it("writes proposals for the best requests at 10:00 and leaves them in the chat with a notification, once a day", async () => {
    const env = setup({
      mails: [{ id: "m1", from: "jobs@workana.com", subject: "Proyectos", body: "varios" }],
      items: () => [job("gmail:m1", "Landing", 90, "https://www.workana.com/job/landing"), job("gmail:m1", "App", 75, "https://www.workana.com/job/app"), job("gmail:m1", "Logo", 30, "https://www.workana.com/job/logo")],
    });
    await env.hunter.tick(at("2026-12-09T12:00:00Z"));
    expect(env.sent.map((entry) => entry.kind)).toEqual(["chat_message", "push"]);
    expect(env.sent[0]?.payload.text).toMatch(/^Pedido que vale la pena en Workana: Landing/);
    env.sent.length = 0;

    await env.hunter.tick(at("2026-12-09T13:00:00Z"));

    expect(env.calls.filter((call) => call.role === "completion")).toHaveLength(2);
    expect(env.calls.find((call) => call.role === "completion")?.prompt).toContain("We need a landing page for our bakery.");
    const chat = env.sent.find((entry) => entry.kind === "chat_message");
    expect(chat?.payload.text).toMatch(/^Pedidos de hoy: te dejé 2 propuestas listas \(de 3 pedidos nuevos\)/);
    expect(chat?.payload.cards?.map((card) => card.kind)).toEqual(["link", "document", "link", "document"]);
    expect(chat?.payload.cards?.[1]).toMatchObject({ title: "Propuesta 1 · Landing", text: "Hi! I can build this landing page in a week." });
    expect(env.sent.find((entry) => entry.kind === "push")?.payload).toMatchObject({ body: "Clientes: 2 propuestas listas para mandar", url: "/trabajo" });
    expect(env.store.pendingJobs(at("2026-12-01T00:00:00Z"))).toEqual([]);

    await env.hunter.tick(at("2026-12-09T14:30:00Z"));
    expect(env.sent.filter((entry) => entry.kind === "chat_message")).toHaveLength(1);
  });

  it("keeps the requests and tries the digest again later when a proposal fails", async () => {
    let fail = true;
    const env = setup({
      mails: [{ id: "m1", from: "jobs@workana.com", subject: "Proyectos", body: "uno" }],
      items: () => [job("gmail:m1", "Landing", 75, "https://www.workana.com/job/landing")],
      proposal: () => { if (fail) throw new Error("quota"); return "Hola, lo armo."; },
    });
    await env.hunter.tick(at("2026-12-09T13:00:00Z"));
    expect(env.sent).toEqual([]);
    expect(env.store.pendingJobs(at("2026-12-01T00:00:00Z"))).toHaveLength(1);

    fail = false;
    await env.hunter.tick(at("2026-12-09T13:10:00Z"));
    expect(env.sent).toEqual([]);
    await env.hunter.tick(at("2026-12-09T13:31:00Z"));
    expect(env.sent.find((entry) => entry.kind === "chat_message")?.payload.cards?.[1]).toMatchObject({ text: "Hola, lo armo." });
  });

  it("says so at 10:00 when nothing fits, without a notification", async () => {
    const env = setup();
    await env.hunter.tick(at("2026-12-09T13:00:00Z"));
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
    await env.hunter.tick(at("2026-12-09T13:00:00Z"));
    expect(env.calls).toEqual([]);
    expect(env.sent).toEqual([]);
  });
});

describe("LeadHunter platform messages", () => {
  const fiverr = (id: string, body: string): Mail => ({ id, from: "Fiverr <noreply@e.fiverr.com>", subject: "You have a new message", body });
  const message = (input: string, details: string, who = "ana"): Item => ({ input, kind: "message", title: `${who}: React bug`, url: `https://www.fiverr.com/inbox/${who}`, budget: null, summary: "Piden arreglar un bug en una app React.", details, language: "en", score: 100, reason: "Le escribió un cliente." });
  const board = (env: ReturnType<typeof setup>) => env.store.board(at("2026-12-01T00:00:00Z"));

  it("writes the reply to a client's message at once, leaves it on the card and writes again when the client answers", async () => {
    const mails = [fiverr("f1", "Ana: Can you fix a bug in my React cart?")];
    const env = setup({
      mails,
      items: (prompt) => [
        ...(prompt.includes("gmail:f1") ? [message("gmail:f1", "Can you fix a bug in my React cart?")] : []),
        ...(prompt.includes("gmail:f2") ? [message("gmail:f2", "Great, can you start today?")] : []),
      ],
      proposal: (prompt) => (prompt.includes("start today") ? "Yes, I can start today once you place the order." : "Hi Ana! I can fix it within the bug fix offer, USD 200."),
    });

    await env.hunter.tick(at("2026-12-09T11:00:00Z"));

    const first = env.calls.find((call) => call.role === "completion");
    expect(first?.system).toContain("en Fiverr");
    expect(first?.prompt).toContain("Can you fix a bug in my React cart?");
    expect(board(env)).toEqual([expect.objectContaining({ kind: "message", status: "proposed", proposal: "Hi Ana! I can fix it within the bug fix offer, USD 200." })]);
    const chat = env.sent.find((entry) => entry.kind === "chat_message");
    expect(chat?.payload.text).toMatch(/^Te escribió un cliente en Fiverr: ana: React bug\. .*\nTe dejé la respuesta lista: .*\nOjo: /s);
    expect(chat?.payload.cards?.map((card) => card.kind)).toEqual(["link", "document"]);
    expect(env.sent.find((entry) => entry.kind === "push")?.payload.body).toBe("Te escribió un cliente en Fiverr: ana: React bug. Te dejé la respuesta lista.");

    const id = board(env)[0]?.id as string;
    env.store.move(id, { status: "sent" }, at("2026-12-09T11:01:00Z"));
    mails.push(fiverr("f2", "Ana: Great, can you start today?"));
    await env.hunter.tick(at("2026-12-09T11:02:00Z"));

    expect(env.calls.filter((call) => call.role === "completion")[1]?.prompt).toContain("Mensaje anterior del cliente: Can you fix a bug in my React cart?");
    expect(board(env)).toEqual([expect.objectContaining({ id, status: "proposed", details: "Great, can you start today?", proposal: "Yes, I can start today once you place the order." })]);
    expect(env.sent.filter((entry) => entry.kind === "push")).toHaveLength(2);
  });

  it("only tells the owner, with a safety tip, when the reply would be risky, and links the inbox when the mail has no link", async () => {
    const env = setup({
      mails: [fiverr("f1", "Ana: let's talk on WhatsApp"), fiverr("f3", "Bob: see my site")],
      items: (prompt) => [
        ...(prompt.includes("gmail:f1") ? [{ ...message("gmail:f1", "Let's talk on WhatsApp"), url: null }] : []),
        ...(prompt.includes("gmail:f3") ? [message("gmail:f3", "See my site", "bob")] : []),
      ],
      proposal: (prompt) => (prompt.includes("WhatsApp") ? "NADA" : "Sure, see https://evil.example.com/cv"),
    });

    await env.hunter.tick(at("2026-12-09T11:00:00Z"));

    expect(board(env).map((lead) => [lead.status, lead.proposal, lead.url])).toEqual(
      expect.arrayContaining([
        ["new", null, "https://www.fiverr.com/inbox"],
        ["new", null, "https://www.fiverr.com/inbox/bob"],
      ]),
    );
    const chats = env.sent.filter((entry) => entry.kind === "chat_message").map((entry) => entry.payload.text);
    expect(chats).toHaveLength(2);
    for (const text of chats) expect(text).toMatch(/No te escribí respuesta: .*\nOjo: no abras archivos ni links que te mande, y nunca pongas tu tarjeta/);
    const pushes = env.sent.filter((entry) => entry.kind === "push").map((entry) => entry.payload.body);
    expect(pushes).toEqual(["Te escribió un cliente en Fiverr: ana: React bug. Abrilo para contestar.", "Te escribió un cliente en Fiverr: bob: React bug. Abrilo para contestar."]);
  });
});

describe("LeadHunter applications by mail", () => {
  const request = (id: number, contact: string): Post => ({ id, text: `SEEKING FREELANCER | Acme ${id} | React dashboard | Remote<p>Email ${contact} with HN in the subject.`, created_at: "2026-12-08T10:00:00Z" });
  const mailJob = (id: number, email: string, score = 75): Item => ({ ...job(`hn:${id}`, `Acme ${id} full stack`, score), email });
  const mail = (body: string) => JSON.stringify({ subject: "HN: React contract", body });

  it("emails a request that asks for applications by mail once, from the configured account, and moves it to sent", async () => {
    const env = setup({
      posts: [request(4, "jobs@acme.io")],
      items: (prompt) => (prompt.includes("hn:4") ? [mailJob(4, "jobs@acme.io")] : []),
      proposal: () => mail("Hi! I can start this week.\n\nLorenzo Minervino\nhttps://lminervino18.com\nhttps://github.com/lminervino18."),
    });

    await env.hunter.tick(at("2026-12-09T13:00:00Z"));

    expect(env.sentMails).toEqual([{ label: "personal", to: ["jobs@acme.io"], subject: "HN: React contract", body: expect.stringContaining("I can start this week") }]);
    expect(env.calls.find((call) => call.role === "completion")?.system).toContain('{"subject":"...","body":"..."}');
    const lead = env.store.board(at("2026-12-01T00:00:00Z"))[0];
    expect(lead).toMatchObject({ status: "sent", contactEmail: "jobs@acme.io", proposal: expect.stringContaining("I can start this week") });
    const chat = env.sent.find((entry) => entry.kind === "chat_message");
    expect(chat?.payload.text).toMatch(/^Pedidos de hoy: mandé 1 postulación por mail \(de 1 pedidos nuevos\)/);
    expect(chat?.payload.text).toContain("mail enviado a acme.io");
    expect(chat?.payload.text).not.toContain("Copiar y abrir");
    expect(env.sent.find((entry) => entry.kind === "push")?.payload.body).toBe("Clientes: 1 mail enviado");

    await env.hunter.tick(at("2026-12-10T13:00:00Z"));
    expect(env.sentMails).toHaveLength(1);
  });

  it("leaves an application as a proposal when its mail carries a foreign link or cannot go out", async () => {
    const env = setup({
      posts: [request(4, "jobs@acme.io"), request(5, "hiring@beta.dev")],
      items: (prompt) => [...(prompt.includes("hn:4") ? [mailJob(4, "jobs@acme.io", 78)] : []), ...(prompt.includes("hn:5") ? [mailJob(5, "hiring@beta.dev", 75)] : [])],
      proposal: (prompt) => mail(prompt.includes("Acme 4") ? "See https://evil.example.com/cv" : "Hi, see https://lminervino18.com/projects"),
      failSend: (to) => to === "hiring@beta.dev",
    });

    await env.hunter.tick(at("2026-12-09T13:00:00Z"));

    expect(env.sentMails).toEqual([]);
    expect(env.store.board(at("2026-12-01T00:00:00Z")).map((lead) => [lead.status, lead.emailedAt])).toEqual([["proposed", null], ["proposed", null]]);
    const text = env.sent.find((entry) => entry.kind === "chat_message")?.payload.text;
    expect(text).toMatch(/^Pedidos de hoy: te dejé 2 propuestas listas/);
    expect(text).toContain("No pude mandar el mail de la 1, la 2: quedó como propuesta para que la mandes vos.");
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
