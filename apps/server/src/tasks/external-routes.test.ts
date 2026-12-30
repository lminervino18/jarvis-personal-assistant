import { ProviderError } from "../integrations/provider-api.js";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import type { SiteRequest } from "../design/site-audit.js";
import { AccessError } from "../projects/product-access.js";
import { ShipError, type ProjectShipper } from "../projects/project-shipper.js";
import { ProjectError, type RepoProjects } from "../projects/repo-projects.js";
import { OVANTE_SOURCE, productState, registerExternalProductRoutes } from "./external-routes.js";
import { TaskService } from "./task-service.js";
import { TaskStore } from "./task-store.js";
import { WorkLayout } from "./workspace.js";

const KEY = "clave-sintetica-de-prueba";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Audits = NonNullable<ConstructorParameters<typeof TaskService>[5]>;

async function setup(audits?: Audits, shipper?: ProjectShipper, access?: ConstructorParameters<typeof TaskService>[6], shops?: Parameters<typeof registerExternalProductRoutes>[4]) {
  const workDir = mkdtempSync(join(tmpdir(), "jarvis-external-"));
  dirs.push(workDir);
  const store = new TaskStore(openMigratedDatabase(join(workDir, "work.db"), workMigrations));
  const service = new TaskService(store, new WorkLayout(workDir), { defaultBudgetUsd: 5, maxAttachmentBytes: 1024 * 1024 }, undefined, shipper, audits, access);
  const projects = {
    newProject: async (name: string, owner?: string) => {
      if (name === "tomado") throw new ProjectError("invalid_input", "Ya existe el repositorio");
      return { kind: "new" as const, name, ...(owner ? { owner } : {}) };
    },
  } as unknown as RepoProjects;
  const app = Fastify();
  registerExternalProductRoutes(app, service, projects, KEY, shops, { usage: async (name) => (name === "caido" ? Promise.reject(new ProviderError("neon", "unavailable", 503)) : { files: { objects: 6, bytes: 2000 } }) });
  await app.ready();
  const auth = { authorization: `Bearer ${KEY}` };
  const order = (body: Record<string, unknown>, headers: Record<string, string> = auth) => app.inject({ method: "POST", url: "/api/external/products", headers, payload: body });
  return { app, store, service, auth, order, workDir };
}

const ORDER = { ref: "pedido-sintetico-1", title: "Landing de una panadería de prueba", name: "panaderia-prueba", request: "Una landing de una sola página para una panadería inventada." };

describe("products ordered by Ovante", () => {
  it("refuses a call without the key", async () => {
    const { app, order } = await setup();
    expect((await order(ORDER, {})).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/external/products/3f0c0a52-3f55-4d0f-9d57-0d3c7a7f7d11" })).statusCode).toBe(401);
  });

  it("queues a new project that stays out of JARVIS's own lists, with its files", async () => {
    const { app, store, auth, order } = await setup();
    const file = await app.inject({ method: "POST", url: "/api/external/products/files?name=logo.png", headers: { ...auth, "content-type": "image/png" }, payload: Buffer.from("png") });
    expect(file.statusCode).toBe(201);
    const photo = await app.inject({ method: "POST", url: "/api/external/products/files?name=foto-del-local.jpg", headers: { ...auth, "content-type": "image/jpeg" }, payload: Buffer.alloc(3 * 1024 * 1024, 1) });
    expect(photo.statusCode).toBe(201);
    const created = await order({ ...ORDER, attachmentIds: [file.json().id] });
    expect(created.statusCode).toBe(201);
    const task = store.require(created.json().id);
    expect(task).toMatchObject({ source: OVANTE_SOURCE, externalRef: ORDER.ref, kind: "internal", target: { kind: "new", name: ORDER.name } });
    const names = store.attachments(task.id).map((attachment) => attachment.name);
    expect(names).toEqual(expect.arrayContaining(["logo.png", "direccion-artistica-estilos.json", "direccion-artistica-tipografias.json", "direccion-artistica-anti-generico.md"]));
    const state = await app.inject({ method: "GET", url: `/api/external/products/${task.id}`, headers: auth });
    expect(state.json()).toEqual({ status: "working", stage: "En cola", progress: 0.03 });
  });

  it("says why a name is taken and never shows a task Ovante did not order", async () => {
    const { app, service, auth, order } = await setup();
    expect((await order({ ...ORDER, name: "tomado" })).statusCode).toBe(409);
    const own = service.create({ title: "Tarea del dueño", request: "un pedido de prueba sintético" }, new Date());
    if (!own.ok) throw new Error(own.message);
    expect((await app.inject({ method: "GET", url: `/api/external/products/${own.task.id}`, headers: auth })).statusCode).toBe(404);
  });

  it("passes an answer on to the agents when the work waits on a question", async () => {
    const { app, store, auth, order } = await setup();
    const id = (await order(ORDER)).json().id as string;
    store.update(id, { status: "awaiting_owner", blocker: { kind: "question", message: "¿Qué horario publico?" } }, new Date());
    expect(productState(store.require(id))).toMatchObject({ status: "question", question: "¿Qué horario publico?" });
    const answer = await app.inject({ method: "POST", url: `/api/external/products/${id}/feedback`, headers: auth, payload: { message: "De 7 a 20" } });
    expect(answer.statusCode).toBe(202);
    expect(store.require(id)).toMatchObject({ status: "queued", pendingFeedback: ["De 7 a 20"] });
  });

  it("gives the agents the files a request for changes brings, once each", async () => {
    const { app, store, auth, order } = await setup();
    const id = (await order(ORDER)).json().id as string;
    store.update(id, { status: "awaiting_owner", blocker: { kind: "question", message: "¿Me dejás la plantilla nueva?" } }, new Date());
    const upload = async (body: string) =>
      (await app.inject({ method: "POST", url: "/api/external/products/files?name=guia-tienda-plantilla.tgz", headers: { ...auth, "content-type": "application/gzip" }, payload: Buffer.from(body) })).json().id as string;
    const [first, again] = [await upload("motor nuevo"), await upload("motor nuevo")];
    const change = (attachmentIds: string[]) => app.inject({ method: "POST", url: `/api/external/products/${id}/feedback`, headers: auth, payload: { message: "Actualizá el motor", attachmentIds } });

    const before = store.attachments(id).length;
    expect((await change([first])).statusCode).toBe(202);
    expect(store.attachments(id).map((attachment) => attachment.name)).toContain("guia-tienda-plantilla.tgz");
    expect(store.require(id).pendingFeedback[0]).toContain(`../request/files/${first.slice(0, 8)}-guia-tienda-plantilla.tgz`);
    expect((await change([again])).statusCode).toBe(202);
    expect(store.attachments(id)).toHaveLength(before + 1);
    expect(store.require(id).pendingFeedback[1]).toBe("Actualizá el motor");
  });

  it("describes the product with the plan's goal, not with the last round's report", async () => {
    const { store, order } = await setup();
    const id = (await order(ORDER)).json().id as string;
    const report = { status: "done" as const, summary: "Saqué una etiqueta del formulario", changes: [], commandsRun: [], deliverables: [], criteria: [], questions: [], approvalsNeeded: [] };
    store.update(id, { status: "running", phase: "review", report }, new Date());
    expect(productState(store.require(id)).summary).toBe("Saqué una etiqueta del formulario");
    const spec = { goal: "Landing de una panadería con formulario de consultas", deliverables: [], acceptanceCriteria: [{ id: "c1", text: "Compila", verification: "npm run build" }], assumptions: [], blockingQuestions: [], externalEffects: [] };
    store.update(id, { spec }, new Date());
    expect(productState(store.require(id)).summary).toBe("Landing de una panadería con formulario de consultas");
  });

  it("reports each step as a share of the way and the site when it is published", async () => {
    const { store, order } = await setup();
    const id = (await order(ORDER)).json().id as string;
    const at = (patch: Parameters<TaskStore["update"]>[1]) => {
      store.update(id, patch, new Date());
      return productState(store.require(id), store.publications(id));
    };
    expect(at({ status: "running", phase: "plan" })).toMatchObject({ stage: "Planeando", progress: 0.1 });
    expect(at({ status: "running", phase: "execute" })).toMatchObject({ stage: "Construyendo", progress: 0.3 });
    expect(at({ status: "running", phase: "review", iteration: 1 })).toMatchObject({ stage: "Revisando", progress: 0.7 });
    expect(at({ status: "running", phase: "execute", iteration: 1 })).toMatchObject({ stage: "Corrigiendo", progress: 0.75 });
    expect(at({ status: "ready" })).toMatchObject({ status: "working", stage: "Preparando la versión de revisión", progress: 0.88 });
    const review = store.createPublication(id, "feat: add the landing", new Date("2026-12-26T10:00:00Z"), "new", "preview");
    if (!review) throw new Error("no publication");
    store.updatePublication(review.id, { status: "published", url: "https://panaderia-prueba-abc.vercel.test", repo: "owner/panaderia-prueba" }, new Date());
    expect(at({ status: "accepted" })).toEqual({ status: "working", stage: "Auditando cómo se ve", progress: 0.89, repo: "owner/panaderia-prueba" });
    store.setAudit(review.id, { status: "done", problems: [], returned: false });
    expect(at({ status: "accepted" })).toEqual({ status: "review", stage: "Lista para revisar", progress: 0.9, url: "https://panaderia-prueba-abc.vercel.test", repo: "owner/panaderia-prueba" });
    store.setAudit(review.id, { status: "done", problems: ["Hay scroll horizontal"], returned: false });
    expect(at({ status: "accepted" })).toMatchObject({ status: "review", audit: { problems: ["Hay scroll horizontal"] } });
    store.setAudit(review.id, { status: "skipped", reason: "Sin navegador" });
    expect(at({ status: "accepted" })).toMatchObject({ status: "review", audit: { problems: [], skipped: "Sin navegador" } });
    const live = store.createPublication(id, "feat: add the landing", new Date("2026-12-26T11:00:00Z"), "new", "production");
    if (!live) throw new Error("no publication");
    expect(at({ status: "accepted" })).toMatchObject({ status: "working", stage: "Publicando", progress: 0.95 });
    store.updatePublication(live.id, { status: "published", url: "https://sol.example.com" }, new Date());
    expect(at({ status: "accepted" })).toMatchObject({ status: "done", progress: 1, url: "https://sol.example.com", liveUrl: "https://sol.example.com" });
    expect(at({ status: "running", phase: "execute", iteration: 2 })).toMatchObject({ status: "working", stage: "Corrigiendo", liveUrl: "https://sol.example.com" });
  });

  it("publishes the review version only when Ovante approves it, and keeps the host the order named", async () => {
    const { app, store, auth, order } = await setup();
    const id = (await order({ ...ORDER, domain: "sol.ovante.example" })).json().id as string;
    expect(store.require(id).target).toEqual({ kind: "new", name: ORDER.name, domain: "sol.ovante.example" });
    const approve = () => app.inject({ method: "POST", url: `/api/external/products/${id}/approve`, headers: auth });
    expect((await approve()).statusCode).toBe(409);
    expect((await order({ ...ORDER, name: "otra", domain: "no es un host" })).statusCode).toBe(400);
    const held = (await order({ ...ORDER, ref: "pedido-sintetico-2", name: "en-la-organizacion", owner: "estudio-org" })).json().id as string;
    expect(store.require(held).target).toEqual({ kind: "new", name: "en-la-organizacion", owner: "estudio-org" });
    expect((await order({ ...ORDER, ref: "pedido-sintetico-3", name: "otra", owner: "no/vale" })).statusCode).toBe(400);
  });

  it("takes a product down once nothing of it is working, and files its task", async () => {
    const retired: string[] = [];
    const shipper = { retire: async (name: string, repo?: string) => void retired.push(`${name} ${repo}`) } as unknown as ProjectShipper;
    const { app, store, auth, order } = await setup(undefined, shipper);
    const id = (await order(ORDER)).json().id as string;
    const retire = (headers: Record<string, string> = auth) => app.inject({ method: "POST", url: `/api/external/products/${id}/retire`, headers });
    expect((await retire({})).statusCode).toBe(401);
    expect((await retire()).json()).toMatchObject({ message: expect.stringMatching(/esperá a que termine/) });
    store.update(id, { status: "accepted" }, new Date("2026-12-28T10:02:00Z"));
    const version = store.createPublication(id, "feat: sol", new Date("2026-12-28T10:03:00Z"), "new", "preview");
    if (!version) throw new Error("no publication");
    store.updatePublication(version.id, { status: "published", url: "https://sol-review.example.com", repo: "owner/panaderia-prueba" }, new Date("2026-12-28T10:04:00Z"));
    expect((await retire()).statusCode).toBe(200);
    expect(retired).toEqual(["panaderia-prueba owner/panaderia-prueba"]);
    expect(store.require(id).archivedAt).toBeDefined();
  });

  it("suspends and reactivates the site of a published product, and says what it is using", async () => {
    const asked: string[] = [];
    const shipper = { suspend: async (name: string, suspended: boolean) => void asked.push(`${name} ${suspended}`) } as unknown as ProjectShipper;
    const { app, store, auth, order } = await setup(undefined, shipper);
    const id = (await order(ORDER)).json().id as string;
    const call = (action: string, method: "POST" | "GET" = "POST", headers: Record<string, string> = auth) => app.inject({ method, url: `/api/external/products/${id}/${action}`, headers });
    expect((await call("suspend", "POST", {})).statusCode).toBe(401);
    expect((await call("suspend")).json()).toMatchObject({ message: "Solo se suspende un producto que ya está publicado." });
    store.update(id, { status: "accepted" }, new Date("2026-12-28T10:02:00Z"));
    const live = store.createPublication(id, "feat: sol", new Date("2026-12-28T10:03:00Z"), "new", "production");
    if (!live) throw new Error("no publication");
    store.updatePublication(live.id, { status: "published", url: "https://sol.example.com" }, new Date("2026-12-28T10:04:00Z"));
    expect((await call("suspend")).statusCode).toBe(200);
    expect((await call("resume")).statusCode).toBe(200);
    expect(asked).toEqual(["panaderia-prueba true", "panaderia-prueba false"]);
    expect((await call("usage", "GET", {})).statusCode).toBe(401);
    expect((await call("usage", "GET")).json()).toEqual({ files: { objects: 6, bytes: 2000 } });
    const down = (await order({ ...ORDER, ref: "pedido-sintetico-caido", name: "caido" })).json().id as string;
    expect((await app.inject({ method: "GET", url: `/api/external/products/${down}/usage`, headers: auth })).statusCode).toBe(502);
  });

  it("answers a published shop's own state, and nothing for what is not a shop in production", async () => {
    const SHOP = { engine: "0.4.0", shop: "0.4.0", alerts: ["stuck_messages"], ordersToReview: 0, ordersToPrepare: 2, stuckMessages: 1, backgroundPassAt: "2026-12-30T05:07:00.000Z" };
    const asked: string[] = [];
    const shops = {
      state: async (product: string, site: string) => {
        asked.push(`${product} ${site}`);
        if (product === "caida") throw new AccessError("La tienda no respondió al pedido de estado.");
        return product === "sin-tienda" ? undefined : SHOP;
      },
    } as unknown as Parameters<typeof registerExternalProductRoutes>[4];
    const { app, store, auth, order } = await setup(undefined, undefined, undefined, shops);
    const publish = (id: string, stage: "preview" | "production", url: string) => {
      const version = store.createPublication(id, "feat: tienda", new Date("2026-12-30T10:00:00Z"), "new", stage);
      if (!version) throw new Error("no publication");
      store.updatePublication(version.id, { status: "published", url }, new Date("2026-12-30T10:01:00Z"));
    };
    const state = (id: string, headers: Record<string, string> = auth) => app.inject({ method: "GET", url: `/api/external/products/${id}/state`, headers });
    const id = (await order(ORDER)).json().id as string;
    expect((await state(id, {})).statusCode).toBe(401);
    expect((await state("3f0c0a52-3f55-4d0f-9d57-0d3c7a7f7d11")).statusCode).toBe(404);
    publish(id, "preview", "https://panaderia-prueba-abc.vercel.test");
    expect((await state(id)).json()).toEqual({});
    expect(asked).toHaveLength(0);
    publish(id, "production", "https://panaderia.example.test");
    expect((await state(id)).json()).toEqual(SHOP);
    expect(asked).toEqual(["panaderia-prueba https://panaderia.example.test"]);
    const plain = (await order({ ...ORDER, ref: "pedido-sintetico-sin-tienda", name: "sin-tienda" })).json().id as string;
    publish(plain, "production", "https://sin-tienda.example.test");
    expect((await state(plain)).json()).toEqual({});
    const down = (await order({ ...ORDER, ref: "pedido-sintetico-caida", name: "caida" })).json().id as string;
    publish(down, "production", "https://caida.example.test");
    const failed = await state(down);
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toEqual({ error: "product", message: "La tienda no respondió al pedido de estado." });
  });

  it("publishes again only a product whose last publication failed", async () => {
    const { app, store, auth, order } = await setup();
    const id = (await order(ORDER)).json().id as string;
    const republish = () => app.inject({ method: "POST", url: `/api/external/products/${id}/republish`, headers: auth });
    expect((await republish()).statusCode).toBe(409);
    const version = store.createPublication(id, "feat: sol", new Date("2026-12-28T10:00:00Z"), "new", "preview");
    if (!version) throw new Error("no publication");
    store.updatePublication(version.id, { status: "published", url: "https://sol-review.example.com" }, new Date("2026-12-28T10:01:00Z"));
    expect((await republish()).json()).toMatchObject({ error: "not_failed" });
    store.update(id, { status: "accepted" }, new Date("2026-12-28T10:02:00Z"));
    store.updatePublication(version.id, { status: "failed", message: "Vercel no pudo publicarlo." }, new Date("2026-12-28T10:03:00Z"));
    const note = await app.inject({ method: "POST", url: `/api/external/products/${id}/feedback`, headers: auth, payload: { message: "Falta una migración" } });
    expect(note.statusCode).toBe(202);
    expect(store.require(id)).toMatchObject({ status: "queued", pendingFeedback: ["Falta una migración"] });
    expect((await app.inject({ method: "POST", url: `/api/external/products/${id}/republish` })).statusCode).toBe(401);
  });

  it("puts the version production had before back at the host, and can undo it", async () => {
    const restored: string[] = [];
    const host = { down: false };
    const shipper = {
      restore: async (name: string, deployment: string) => {
        if (host.down) throw new ShipError("deploy", "Vercel no pudo volver a la versión anterior (respondió 500).");
        restored.push(`${name} ${deployment}`);
      },
    } as unknown as ProjectShipper;
    const { app, store, auth, order } = await setup(undefined, shipper);
    const id = (await order(ORDER)).json().id as string;
    store.update(id, { status: "accepted" }, new Date());
    const restore = () => app.inject({ method: "POST", url: `/api/external/products/${id}/restore`, headers: auth });
    const live = (deployment: string, at: string) => {
      const version = store.createPublication(id, `feat: ${deployment}`, new Date(at), "new", "production");
      if (!version) throw new Error("no publication");
      store.updatePublication(version.id, { status: "published", url: "https://sol.example.com", deployment }, new Date(at));
    };
    const state = () => productState(store.require(id), store.publications(id));
    live("dpl_1", "2026-12-28T10:00:00Z");
    expect(state().restorable).toBeUndefined();
    expect((await restore()).statusCode).toBe(409);
    live("dpl_2", "2026-12-28T11:00:00Z");
    expect(state()).toMatchObject({ status: "done", restorable: true });
    expect((await app.inject({ method: "POST", url: `/api/external/products/${id}/restore` })).statusCode).toBe(401);
    host.down = true;
    expect((await restore()).json()).toMatchObject({ message: "Vercel no pudo volver a la versión anterior (respondió 500)." });
    expect(state()).toMatchObject({ status: "done", restorable: true });
    expect(store.publications(id)).toHaveLength(2);
    host.down = false;
    expect((await restore()).statusCode).toBe(202);
    expect(store.publication(id)).toMatchObject({ status: "published", stage: "production", deployment: "dpl_1", url: "https://sol.example.com" });
    expect(state()).toMatchObject({ status: "done", restorable: true, liveUrl: "https://sol.example.com" });
    expect((await restore()).statusCode).toBe(202);
    expect(store.publication(id)?.deployment).toBe("dpl_2");
    expect(restored).toEqual(["panaderia-prueba dpl_1", "panaderia-prueba dpl_2"]);
  });

  it("adds the customer's own domain to a published product and answers the DNS it needs", async () => {
    const asked: string[] = [];
    const shipper = {
      ownDomain: async (name: string, host: string) => {
        asked.push(`${name} ${host}`);
        if (host === "tomado.example") throw new ShipError("domain", "tomado.example ya está en uso por otro proyecto de Vercel.");
        return [{ host, ready: false, records: [{ type: "A", host, value: "216.198.79.1" }] }];
      },
    } as unknown as ProjectShipper;
    const { app, store, auth, order } = await setup(undefined, shipper);
    const id = (await order(ORDER)).json().id as string;
    const domain = (name: unknown, headers: Record<string, string> = auth) => app.inject({ method: "POST", url: `/api/external/products/${id}/domain`, headers, payload: { domain: name } });
    expect((await domain("sol.example", {})).statusCode).toBe(401);
    expect((await domain("no es un dominio")).statusCode).toBe(400);
    expect((await domain("sol.example")).statusCode).toBe(409);
    store.update(id, { status: "accepted" }, new Date());
    const live = store.createPublication(id, "feat: add the landing", new Date(), "new", "production");
    if (!live) throw new Error("no publication");
    store.updatePublication(live.id, { status: "published", url: "https://sol.ovante.example", deployment: "dpl_1" }, new Date());
    expect((await domain("sol.example")).json()).toEqual({ hosts: [{ host: "sol.example", ready: false, records: [{ type: "A", host: "sol.example", value: "216.198.79.1" }] }] });
    expect((await domain("tomado.example")).json()).toMatchObject({ message: "tomado.example ya está en uso por otro proyecto de Vercel." });
    expect(asked).toEqual(["panaderia-prueba sol.example", "panaderia-prueba tomado.example"]);
  });

  function reviewed(store: TaskStore, id: string, at: string) {
    store.update(id, { status: "accepted" }, new Date(at));
    const version = store.createPublication(id, "feat: add the landing", new Date(at), "new", "preview");
    if (!version) throw new Error("no publication");
    store.updatePublication(version.id, { status: "published", url: "https://panaderia-prueba-abc.vercel.test" }, new Date(at));
    return version.id;
  }

  it("asks a product with a panel for an access link, so the audit walks the panel too, and reports the one that gives none", async () => {
    const asked: SiteRequest[] = [];
    const views = [{ viewport: "390 px", problems: [], shots: [] }, { viewport: "390 px · panel /admin", problems: [], shots: [{ label: "inicio", png: Buffer.from("panel") }] }];
    const audits: Audits = { enqueueSite: (site) => (asked.push(site), `review-${asked.length}`), outcome: () => ({ status: "done", views }), discard: () => undefined };
    const invited: string[] = [];
    let fails = false;
    const access = {
      has: (product: string) => product === ORDER.name,
      invite: async (product: string, site: string, person: { email: string; role: string }) => {
        invited.push(`${product} ${site} ${person.email} ${person.role}`);
        if (fails) throw new AccessError("El producto no respondió al pedido de acceso.");
        return `${site}/admin/reset/sintetico`;
      },
    };
    const { store, service, order } = await setup(audits, undefined, access);
    const id = (await order(ORDER)).json().id as string;
    reviewed(store, id, "2026-12-27T10:00:00Z");
    service.auditPreviews(new Date("2026-12-27T10:00:05Z"));
    service.auditPreviews(new Date("2026-12-27T10:00:06Z"));
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(invited).toEqual(["panaderia-prueba https://panaderia-prueba-abc.vercel.test auditoria@ovante.com.ar editor"]);
    expect(asked[0]?.panel).toEqual({ access: "https://panaderia-prueba-abc.vercel.test/admin/reset/sintetico", email: "auditoria@ovante.com.ar" });
    service.auditPreviews(new Date("2026-12-27T10:00:10Z"));
    expect(store.require(id).pendingFeedback[0]).toMatch(/Las capturas «panel» muestran el panel/);

    fails = true;
    reviewed(store, id, "2026-12-27T11:00:00Z");
    service.auditPreviews(new Date("2026-12-27T11:00:05Z"));
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]?.panel).toEqual({ problem: "El panel no dio un enlace de acceso: El producto no respondió al pedido de acceso." });

    const plain = await setup(audits, undefined, { ...access, has: () => false });
    const other = (await plain.order(ORDER)).json().id as string;
    reviewed(plain.store, other, "2026-12-27T12:00:00Z");
    plain.service.auditPreviews(new Date("2026-12-27T12:00:05Z"));
    expect(asked[2]).toEqual({ url: "https://panaderia-prueba-abc.vercel.test", indexable: true });
  });

  it("opens a review version in the browser and sends it back to the agents with the captures the first time", async () => {
    const asked: { url: string; indexable: boolean }[] = [];
    const seen: { views?: { viewport: string; problems: string[]; shots: { label: string; png: Buffer }[] }[] } = {};
    const audits: Audits = {
      enqueueSite: (site) => {
        asked.push(site);
        return "review-1";
      },
      outcome: () => (seen.views ? { status: "done", views: seen.views } : { status: "pending" }),
      discard: () => undefined,
    };
    const { app, auth, store, service, order, workDir } = await setup(audits);
    const id = (await order({ ...ORDER, demo: true })).json().id as string;
    const first = reviewed(store, id, "2026-12-27T10:00:00Z");
    service.auditPreviews(new Date("2026-12-27T10:00:05Z"));
    expect(asked).toEqual([{ url: "https://panaderia-prueba-abc.vercel.test", indexable: false }]);
    service.auditPreviews(new Date("2026-12-27T10:00:10Z"));
    expect(asked).toHaveLength(1);
    expect(store.publication(id)?.audit).toMatchObject({ status: "pending", review: "review-1" });

    seen.views = [
      { viewport: "390 px", problems: [], shots: [{ label: "inicio", png: Buffer.from("png") }] },
      { viewport: "1440 px", problems: [], shots: [] },
      { viewport: "iPhone con Safari", problems: [], shots: [{ label: "inicio", png: Buffer.from("iphone") }] },
    ];
    const shots = [
      { file: "390px-1.png", view: "390 px" },
      { file: "iphone-con-safari-1.png", view: "iPhone con Safari" },
    ];
    service.auditPreviews(new Date("2026-12-27T10:00:15Z"));
    expect(store.publication(id)?.audit).toEqual({ status: "done", problems: [], returned: true, folder: join("auditoria", "1"), shots });
    expect(existsSync(join(workDir, "tasks", id, "context", "auditoria", "1", "390px-1.png"))).toBe(true);
    expect(existsSync(join(workDir, "tasks", id, "context", "auditoria", "1", "iphone-con-safari-1.png"))).toBe(true);
    const task = store.require(id);
    expect(task.status).toBe("queued");
    expect(task.pendingFeedback[0]).toContain("../context/auditoria/1/");
    expect(task.pendingFeedback[0]).toContain("primera vez");

    store.setAudit(first, { status: "done", problems: [], returned: true });
    reviewed(store, id, "2026-12-27T11:00:00Z");
    service.auditPreviews(new Date("2026-12-27T11:00:05Z"));
    service.auditPreviews(new Date("2026-12-27T11:00:10Z"));
    expect(store.publication(id)?.audit).toEqual({ status: "done", problems: [], returned: false, folder: join("auditoria", "2"), shots });
    expect(store.require(id).status).toBe("accepted");

    const state = await app.inject({ method: "GET", url: `/api/external/products/${id}`, headers: auth });
    expect(state.json()).toMatchObject({ status: "review", shots });
    const shot = await app.inject({ method: "GET", url: `/api/external/products/${id}/shots/iphone-con-safari-1.png`, headers: auth });
    expect(shot.headers["content-type"]).toBe("image/png");
    expect(shot.rawPayload.toString()).toBe("iphone");
    expect((await app.inject({ method: "GET", url: `/api/external/products/${id}/shots/iphone-con-safari-1.png` })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: `/api/external/products/${id}/shots/otra-9.png`, headers: auth })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/api/external/products/${id}/shots/..%2Frequest.png`, headers: auth })).statusCode).toBe(404);
  });

  it("leaves a review version for people when the browser never answers", async () => {
    const audits: Audits = { enqueueSite: () => "review-1", outcome: () => ({ status: "pending" }), discard: () => undefined };
    const { store, service, order } = await setup(audits);
    const id = (await order(ORDER)).json().id as string;
    reviewed(store, id, "2026-12-27T10:00:00Z");
    service.auditPreviews(new Date("2026-12-27T10:00:05Z"));
    service.auditPreviews(new Date("2026-12-27T10:30:00Z"));
    expect(store.publication(id)?.audit).toEqual({ status: "skipped", reason: "El navegador no respondió a tiempo." });
    expect(store.require(id).status).toBe("accepted");
  });
});
