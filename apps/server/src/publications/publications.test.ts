import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppService } from "../apps/app-service.js";
import { AppSpool, type AppRequest } from "../apps/app-spool.js";
import { AppStore } from "../apps/app-store.js";
import { AttachmentStore } from "../attachments/attachment-store.js";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { FileLinks } from "../files/file-links.js";
import { TransferStore } from "../transfers/transfer-store.js";
import { PageStore } from "../pages/page-store.js";
import { Outbox } from "../worker/outbox.js";
import { Publications } from "./publications.js";

const silent = { info: () => {}, warn: () => {} };
const DAY_MS = 86_400_000;
const START = new Date("2026-12-01T12:00:00Z");
const at = (days: number) => new Date(START.getTime() + days * DAY_MS);
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function setup() {
  const root = mkdtempSync(join(tmpdir(), "jarvis-publications-"));
  dirs.push(root);
  const db = openMigratedDatabase(":memory:");
  const pages = new PageStore(db);
  const store = new AppStore(openMigratedDatabase(":memory:", workMigrations));
  const spool = new AppSpool(join(root, "spool"), "k".repeat(40));
  for (const part of ["requests", "results"]) mkdirSync(join(spool.dir, part), { recursive: true });
  const outbox = new Outbox(db);
  const apps = new AppService({ store, spool, workDir: join(root, "work"), baseUrl: "https://p.example.test", outbox, maxActive: 4, log: silent });
  const fileLinks = new FileLinks(db);
  const attachments = new AttachmentStore(db, join(root, "attachments"));
  const publications = new Publications({ baseUrl: "https://p.example.test/", pages, apps, fileLinks, outbox });
  const livePage = (title: string, now = START) => {
    const page = pages.create({ slug: title.toLowerCase(), title, brief: "x" }, now);
    pages.publish(page.id, "<html></html>", now);
    return pages.require(page.slug);
  };
  const liveApp = (title: string, now = START) => {
    const app = apps.create({ title, brief: "x" }, now);
    return store.update(app.id, { status: "live", version: 1 }, now);
  };
  const notices = () => (db.prepare("SELECT kind, payload_json FROM outbox ORDER BY rowid").all() as { kind: string; payload_json: string }[]).map((row) => ({ kind: row.kind, ...(JSON.parse(row.payload_json) as object) }));
  const answer = (status: string) => {
    const app = store.list(10).find((item) => item.stopRequestId)!;
    writeFileSync(join(spool.resultsDir, `${app.stopRequestId}.json`), JSON.stringify({ id: app.stopRequestId, status, at: START.toISOString() }));
  };
  return { db, pages, store, spool, apps, fileLinks, attachments, publications, livePage, liveApp, notices, answer, root };
}

describe("publications", () => {
  it("lists online pages, apps and download links with their links and when each goes away", () => {
    const { publications, livePage, liveApp, fileLinks, attachments, pages } = setup();
    const page = livePage("Cena");
    pages.create({ slug: "borrador", title: "Borrador", brief: "x" }, START);
    const app = liveApp("Juego");
    const file = attachments.save({ name: "gol.mp4", mediaType: "video/mp4", data: Buffer.from("v") }, START)!;
    const link = fileLinks.create(file.id, START);
    const items = publications.list(START);
    expect(items).toHaveLength(3);
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "page", id: page.id, title: "Cena", url: "https://p.example.test/cena", expiresAt: at(7).toISOString(), keepable: true, responses: 0 }),
        expect.objectContaining({ kind: "app", id: String(app.id), url: `https://p.example.test/a/${app.secret}/`, expiresAt: at(7).toISOString(), keepable: true }),
        expect.objectContaining({ kind: "link", id: link.token, title: "gol.mp4", url: `https://p.example.test/d/${link.token}`, keepable: false }),
      ]),
    );
  });

  it("lists every link of a live app, each with its label", () => {
    const { publications, liveApp, store } = setup();
    const app = liveApp("Juego");
    store.update(app.id, { links: [{ label: "Administrador", path: "admin" }, { label: "Público", path: "" }] }, START);
    const [item] = publications.list(START);
    expect(item?.links).toEqual([
      { label: "Público", url: `https://p.example.test/a/${app.secret}/` },
      { label: "Administrador", url: `https://p.example.test/a/${app.secret}/admin` },
    ]);
  });

  it("shows an app in the works first, with its stage and steps, and cleans it up an hour after it fails", () => {
    const { publications, liveApp, apps, store } = setup();
    liveApp("Viejo");
    const app = apps.create({ title: "Nuevo", brief: "x" }, START);
    store.update(app.id, { status: "building", activity: "Armando la portada", steps: [{ content: "a", status: "completed" }, { content: "b", status: "in_progress" }] }, START);
    expect(publications.list(START)[0]).toMatchObject({ title: "Nuevo", state: "working", stage: "Construyendo", url: "", links: [], activity: "Armando la portada", progress: { done: 1, total: 2 }, keepable: false });
    store.update(app.id, { status: "failed", error: "no compiló" }, START);
    expect(publications.list(START)[0]).toMatchObject({ title: "Nuevo", state: "failed", error: "no compiló" });
    publications.sweep(new Date(START.getTime() + 61 * 60_000));
    expect(publications.list(new Date(START.getTime() + 61 * 60_000)).map((item) => item.title)).toEqual(["Viejo"]);
  });

  it("lists projects in the works with their stage and shipped ones with their link, never failed or cancelled, and cannot delete them", () => {
    const { fileLinks, pages } = setup();
    const task = (id: string, status: string, extra: object = {}) => ({ id, title: id, status, phase: "execute", target: { kind: "new", name: "x" }, createdAt: START.toISOString(), ...extra });
    const all = [task("armando", "running"), task("revisando", "running", { phase: "review" }), task("fallo", "failed"), task("listo", "accepted"), task("sin-publicar", "accepted"), task("archivada", "running", { archivedAt: "x" }), { ...task("sin-destino", "running"), target: undefined }];
    const shipped: Record<string, object> = { listo: { status: "published", kind: "new", url: "https://x.example.test" } };
    const tasks = {
      list: (filter: string) => all.filter((item) => (filter === "active" ? item.status === "running" : item.status === "accepted" || item.status === "failed")),
      publication: (id: string) => shipped[id],
    };
    const publications = new Publications({ baseUrl: "https://p.example.test/", pages, tasks: tasks as never, fileLinks, outbox: new Outbox(openMigratedDatabase(":memory:")) });
    const items = publications.list(START);
    expect(items.map((item) => [item.id, item.state, item.stage])).toEqual([["armando", "working", "Construyendo"], ["revisando", "working", "Revisando"], ["listo", "live", undefined]]);
    expect(items[2]).toMatchObject({ links: [{ label: "Sitio", url: "https://x.example.test" }], removable: false });
    expect(publications.remove("task", "listo", START)).toBe(false);
    expect(publications.keep("task", "listo", true, START)).toBe(false);
  });

  it("does not keep an app that never went online, but deletes it", () => {
    const { publications, apps, store } = setup();
    const app = apps.create({ title: "Nuevo", brief: "x" }, START);
    store.update(app.id, { status: "building" }, START);
    expect(publications.keep("app", String(app.id), true, START)).toBe(false);
    expect(publications.remove("app", String(app.id), START)).toBe(true);
    expect(store.require(app.id).status).toBe("stopped");
  });

  it("lists the videos, images and PDFs JARVIS made, for a week, and leaves out what the owner brought", () => {
    const { db, fileLinks, pages } = setup();
    const files = new TransferStore(db);
    files.add({ origin: "download", sender: "Video con IA", name: "video.mp4", mediaType: "video/mp4", size: 5, uploadId: "u1", creation: true }, START);
    files.add({ origin: "download", sender: "PDF de Jarvis", name: "informe.pdf", mediaType: "application/pdf", size: 5, uploadId: "u2", creation: true }, START);
    files.add({ origin: "phone", name: "mio.mov", mediaType: "video/quicktime", size: 5, uploadId: "u3" }, START);
    const publications = new Publications({ baseUrl: "https://p.example.test/", pages, files, fileLinks, outbox: new Outbox(openMigratedDatabase(":memory:")) });
    const items = publications.list(START);
    expect(items.map((item) => item.title).sort()).toEqual(["informe.pdf", "video.mp4"]);
    expect(items.find((item) => item.title === "video.mp4")).toMatchObject({ preview: "video", expiresAt: at(7).toISOString(), removable: true, keepable: false });
    expect(files.list(START, false).map((item) => item.name)).toEqual(["mio.mov"]);
    expect(publications.remove("file", items[0]!.id, START)).toBe(false);
  });

  it("keeps a page past its week, and gives a new version a full week again", () => {
    const { publications, livePage, pages } = setup();
    const page = livePage("Cena");
    pages.publish(page.id, "<html>2</html>", at(3));
    expect(pages.byId(page.id)?.expiresAt).toBe(at(10).toISOString());
    expect(publications.keep("page", page.id, true, at(4))).toBe(true);
    pages.publish(page.id, "<html>3</html>", at(5));
    publications.sweep(at(30));
    expect(pages.byId(page.id)?.expiresAt).toBeNull();
    expect(publications.keep("page", page.id, false, at(30))).toBe(true);
    expect(pages.byId(page.id)?.expiresAt).toBe(at(37).toISOString());
  });

  it("deletes a page with the answers it collected", () => {
    const { publications, livePage, pages, db } = setup();
    const page = livePage("Cena");
    pages.addResponse(page.id, { nombre: "Ana" }, START);
    expect(publications.remove("page", page.id, START)).toBe(true);
    expect(pages.byId(page.id)).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS n FROM page_responses").get()).toEqual({ n: 0 });
    expect(publications.remove("page", page.id, START)).toBe(false);
  });

  it("deletes an app for good through the host, removes its folder here and says nothing in the chat", async () => {
    const { publications, liveApp, apps, store, spool, answer, notices, root } = setup();
    const app = liveApp("Juego");
    const folder = join(root, "work", "apps", String(app.id));
    expect(existsSync(folder)).toBe(true);
    expect(publications.remove("app", String(app.id), START)).toBe(true);
    expect(publications.list(START)).toEqual([expect.objectContaining({ kind: "app", removing: true })]);
    await apps.sync(START);
    const requestId = store.require(app.id).stopRequestId!;
    const request = JSON.parse(readFileSync(join(spool.requestsDir, `${requestId}.json`), "utf8")) as AppRequest;
    expect(request).toMatchObject({ kind: "delete", appId: app.id });
    expect(publications.remove("app", String(app.id), START)).toBe(true);
    expect(store.require(app.id).stopRequestId).toBe(requestId);
    answer("stopped");
    await apps.sync(START);
    expect(store.require(app.id)).toMatchObject({ status: "stopped", purge: true });
    expect(store.require(app.id).archive).toBeUndefined();
    expect(existsSync(folder)).toBe(false);
    expect(publications.list(START)).toEqual([]);
    expect(notices()).toEqual([]);
  });

  it("warns the day before a page or app goes away, once, then deletes what is past its week", async () => {
    const { publications, livePage, liveApp, store, apps, notices, pages } = setup();
    const page = livePage("Cena");
    const app = liveApp("Juego");
    const kept = livePage("Boda");
    publications.keep("page", kept.id, true, START);
    publications.sweep(at(5));
    expect(notices()).toEqual([]);
    publications.sweep(at(6.5));
    publications.sweep(at(6.6));
    const texts = notices().filter((notice) => notice.kind === "chat_message").map((notice) => (notice as { text?: string }).text);
    expect(texts).toEqual(["Mañana se borra la página «Cena». Si la querés más tiempo, fijala con el pin en Creaciones.", "Mañana se borra la app «Juego». Si la querés más tiempo, fijala con el pin en Creaciones."]);
    expect(notices().find((notice) => notice.kind === "push")).toMatchObject({ url: "/publicaciones" });
    publications.sweep(at(7));
    expect(pages.byId(page.id)).toBeUndefined();
    expect(pages.byId(kept.id)).toBeDefined();
    expect(store.require(app.id)).toMatchObject({ status: "stopping", purge: true });
    await apps.sync(at(7));
    expect(store.require(app.id).stopRequestId).toBeDefined();
  });

  it("revokes a download link at once", () => {
    const { publications, fileLinks, attachments } = setup();
    const file = attachments.save({ name: "gol.mp4", mediaType: "video/mp4", data: Buffer.from("v") }, START)!;
    const link = fileLinks.create(file.id, START);
    expect(publications.keep("link", link.token, true, START)).toBe(false);
    expect(publications.remove("link", link.token, START)).toBe(true);
    expect(fileLinks.resolve(link.token, START)).toBeUndefined();
  });
});
