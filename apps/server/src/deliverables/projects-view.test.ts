import { ProjectsView, VideoBrief, type Project } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import type { AppCardData } from "../apps/app-service.js";
import type { App } from "../apps/app-store.js";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { EditPlan } from "../edits/edit-plan.js";
import { EditStore } from "../edits/edit-store.js";
import { PageStore } from "../pages/page-store.js";
import { TaskStore } from "../tasks/task-store.js";
import { VideoStore } from "../videos/video-store.js";
import { appProject, projectsView, type ProjectSources } from "./projects-view.js";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 19, 12, minute));
const LEASE = 60_000;
const shape = (project: Project) => project.steps.map((step) => `${step.label}:${step.state}`);

const BRIEF = VideoBrief.parse({
  title: "Video para Instagram",
  audience: "mis seguidores",
  goal: "announce",
  message: "Arranca el torneo del club el sábado.",
  facts: [],
  purpose: "contarte del torneo",
  scenes: [{ type: "title", title: "Torneo del sábado", narration: "El sábado arranca el torneo del club." }],
});

function media() {
  const db = openMigratedDatabase(":memory:");
  const videos = new VideoStore(db);
  const edits = new EditStore(db);
  const pages = new PageStore(db);
  const sources: ProjectSources = { videos, edits, pages: { list: (limit) => pages.list(limit), url: (page) => `https://p.example.test/${page.slug}` } };
  const only = (id: string) => projectsView(sources, true).projects.find((project) => project.id === id)!;
  return { videos, edits, pages, sources, only };
}

describe("a narrated video as a project", () => {
  it("goes from the script through the voice, the render and the checks, and offers to watch and download it", () => {
    const { videos, only } = media();
    const { videoId } = videos.create(BRIEF, "Lorenzo", at(0));
    const project = () => only(`video:${videoId}`);
    expect(project()).toMatchObject({ kind: "video", title: "Video para Instagram", state: "pending", activity: "En cola.", results: [], actions: [] });
    expect(shape(project())).toEqual(["Preparar el guion:done", "Grabar la voz:current", "Armar el video:next", "Revisar el video:next"]);

    videos.claimNext(at(1), LEASE);
    expect(project()).toMatchObject({ state: "running", activity: "Está grabando la narración." });
    videos.stage(videoId, 1, "render", 0.4, at(2), LEASE);
    expect(shape(project())).toEqual(["Preparar el guion:done", "Grabar la voz:done", "Armar el video:current", "Revisar el video:next"]);
    videos.stage(videoId, 1, "verify", 0.88, at(3), LEASE);
    expect(project().activity).toBe("Está revisando el video terminado.");

    const full = { attachmentId: "11111111-1111-4111-8111-111111111111", name: "video.mp4", mediaType: "video/mp4", size: 10 };
    videos.saveTimeline(videoId, 1, { durationMs: 12_400 } as never, at(4));
    videos.finish(videoId, 1, { files: { full }, qa: { passed: true, checks: [] }, usage: { ttsCharacters: 1, ttsCachedCharacters: 0, renderSeconds: 1, bytes: 10 } }, at(5));
    expect(project()).toMatchObject({ state: "completed", activity: "Listo: dura 0:12.", finishedAt: at(5).toISOString() });
    expect(shape(project()).every((step) => step.endsWith(":done"))).toBe(true);
    expect(project().results).toEqual([
      { label: "Ver video", url: `/api/videos/${videoId}/v/1/watch` },
      { label: "Descargar", url: `/api/attachments/${full.attachmentId}`, download: true },
    ]);

    videos.revise(videoId, { ...BRIEF, title: "Video para Instagram, más corto" }, at(6));
    expect(project()).toMatchObject({ state: "pending", title: "Video para Instagram, más corto", activity: "Versión 2: en cola.", results: [{ label: "Ver la versión anterior", url: `/api/videos/${videoId}/v/1/watch` }] });
  });

  it("marks the stage a failed video had reached and names it instead of the stored error", () => {
    const { videos, only } = media();
    const { videoId } = videos.create(BRIEF, "Lorenzo", at(0));
    videos.claimNext(at(1), LEASE);
    videos.stage(videoId, 1, "render", 0.6, at(2), LEASE);
    videos.fail(videoId, 1, "El render se colgó dos veces.", false, at(3));
    const project = only(`video:${videoId}`);
    expect(project).toMatchObject({ state: "failed", activity: "No se completó: falló en «Armar el video».", results: [] });
    expect(shape(project)).toEqual(["Preparar el guion:done", "Grabar la voz:done", "Armar el video:failed", "Revisar el video:next"]);
  });
});

describe("an edit of the owner's footage as a project", () => {
  const sources = [{ kind: "attachment" as const, id: "a", name: "toma.mov" }];
  const plan = EditPlan.parse({ title: "Reel del asado", clips: [{ id: "a", source: "v1", in: 0.9, out: 3 }], notes: [] });

  it("walks the pipeline's own stages and opens the light copy to watch", () => {
    const { edits, only } = media();
    const { editId } = edits.create({ title: "Video editado", instructions: "un reel", sources }, at(0));
    const project = () => only(`edit:${editId}`);
    expect(shape(project())).toEqual(["Mirar el material:current", "Planear la edición:next", "Preparar las tomas:next", "Editar el video:next", "Revisar el video:next"]);
    edits.claimNext(at(1), LEASE);
    expect(project()).toMatchObject({ state: "running", activity: "Está mirando y escuchando el material." });
    edits.stage(editId, 1, "plan", 0.2, at(2), LEASE);
    edits.savePlan(editId, 1, plan, at(2));
    edits.stage(editId, 1, "render", 0.5, at(3), LEASE);
    expect(project()).toMatchObject({ title: "Reel del asado", activity: "Está editando el video." });
    expect(shape(project()).slice(2, 4)).toEqual(["Preparar las tomas:done", "Editar el video:current"]);
    edits.stage(editId, 1, "verify", 0.86, at(4), LEASE);
    edits.finish(editId, 1, { durationMs: 31_000, file: "/x/final.mp4", size: 10, preview: "22222222-2222-4222-8222-222222222222", notes: [], warnings: [], checks: [], renderSeconds: 9 }, at(5));
    expect(project()).toMatchObject({ state: "completed", activity: "Listo: dura 0:31.", results: [{ label: "Ver video", url: "/api/attachments/22222222-2222-4222-8222-222222222222" }] });
  });

  it("says when a delivered edit did not come out perfect, and where a failed one stopped without its raw error", () => {
    const { edits, only } = media();
    const delivered = edits.create({ title: "Gol", instructions: "x", sources }, at(0));
    edits.claimNext(at(1), LEASE);
    edits.finish(delivered.editId, 1, { durationMs: 9000, file: "/x/f.mp4", size: 1, notes: [], warnings: ["No quedó perfecto: hay un cuadro negro al final."], checks: [], renderSeconds: 1 }, at(2));
    expect(only(`edit:${delivered.editId}`).activity).toBe("No quedó perfecto: hay un cuadro negro al final.");

    const failed = edits.create({ title: "Viaje", instructions: "x", sources }, at(3));
    edits.claimNext(at(4), LEASE);
    edits.stage(failed.editId, 1, "prepare", 0.35, at(5), LEASE);
    edits.fail(failed.editId, 1, "No encontré caras para encuadrar.", false, at(6));
    expect(shape(only(`edit:${failed.editId}`))).toEqual(["Mirar el material:done", "Planear la edición:done", "Preparar las tomas:failed", "Editar el video:next", "Revisar el video:next"]);

    const crashed = edits.create({ title: "Asado", instructions: "x", sources }, at(7));
    edits.claimNext(at(8), LEASE);
    edits.stage(crashed.editId, 1, "render", 0.5, at(9), LEASE);
    edits.fail(crashed.editId, 1, "ENOSPC: no space left on device, write", false, at(10));
    expect(only(`edit:${crashed.editId}`).activity).toBe("No se completó: falló en «Editar el video».");
  });
});

describe("a page as a project", () => {
  it("is written, then published, keeps the previous version online during a change, and counts its answers", () => {
    const { pages, only } = media();
    const page = pages.create({ slug: "cena-ab12c", title: "Cena del viernes", brief: "invitación" }, at(0));
    const project = () => only(`page:${page.id}`);
    expect(project()).toMatchObject({ kind: "page", state: "running", activity: "Está escribiendo la página.", results: [] });
    expect(shape(project())).toEqual(["Escribir la página:current", "Publicarla:next"]);

    pages.publish(page.id, "<html></html>", at(1));
    expect(project()).toMatchObject({ state: "completed", activity: "Está online.", results: [{ label: "Abrir página", url: "https://p.example.test/cena-ab12c" }] });
    pages.addResponse(page.id, { viene: true }, at(2));
    expect(project().activity).toBe("Está online y recibió 1 respuesta.");

    pages.markGenerating(page.id, at(3));
    expect(project()).toMatchObject({ state: "running", activity: "Está aplicando los cambios que pediste; sigue online la versión anterior.", results: [{ label: "Abrir página" }] });
    pages.fail(page.id, "El modelo no respondió.", at(4));
    expect(project()).toMatchObject({ state: "completed", activity: "El último cambio no salió; sigue online la versión anterior." });

    const broken = pages.create({ slug: "rota-ab12c", title: "Rota", brief: "x" }, at(5));
    pages.fail(broken.id, "El modelo no respondió.", at(6));
    expect(only(`page:${broken.id}`)).toMatchObject({ state: "failed", activity: "No se completó: falló en «Escribir la página».", results: [] });
    expect(shape(only(`page:${broken.id}`))).toEqual(["Escribir la página:failed", "Publicarla:next"]);
  });
});

describe("an app as a project", () => {
  const app = (status: App["status"], extra: Partial<App> = {}): App => ({ id: 3, slug: "cena", title: "Cena del viernes", secret: "s3cr3t", status, request: "una app para la cena", steps: [], links: [], version: 1, createdAt: at(0).toISOString(), updatedAt: at(10).toISOString(), purge: false, ...extra });
  const card = (status: App["status"], extra: Partial<AppCardData> = {}): AppCardData => ({
    kind: "app",
    appId: 3,
    title: "Cena del viernes",
    status,
    steps: [
      { text: "Armar la lista de invitados", status: "completed" },
      { text: "Guardar las respuestas en server.mjs", status: "in_progress" },
      { text: "Probarla", status: "pending" },
    ],
    links: [],
    updatedAt: at(10).toISOString(),
    ...extra,
  });

  it("builds, publishes and opens, counting the builder's checklist without showing it", () => {
    const building = appProject(app("building"), card("building", { activity: "Escribiendo el formulario…" }));
    expect(building).toMatchObject({ kind: "app", state: "running", activity: "Escribiendo el formulario (1 de 3 tareas hechas).", actions: [] });
    expect(shape(building)).toEqual(["Construir y revisar la app:current", "Publicarla:next"]);
    expect(JSON.stringify(building)).not.toContain("server.mjs");

    expect(shape(appProject(app("deploying"), card("deploying")))).toEqual(["Construir y revisar la app:done", "Publicarla:current"]);
    const live = appProject(app("live", { liveAt: at(9).toISOString() }), card("live", { url: "https://p.example.test/a/s3cr3t/", links: [{ label: "Admin", url: "https://p.example.test/a/s3cr3t/admin" }], summary: "Lista para la cena. Tiene admin." }));
    expect(live).toMatchObject({ state: "completed", activity: "Lista para la cena.", finishedAt: at(9).toISOString() });
    expect(live.results).toEqual([
      { label: "Abrir app", url: "https://p.example.test/a/s3cr3t/" },
      { label: "Admin", url: "https://p.example.test/a/s3cr3t/admin" },
    ]);
  });

  it("waits for the plan with the time it goes on, and says why it failed", () => {
    expect(appProject(app("queued", { resumeAt: at(30).toISOString() }), card("queued", { activity: "Esperando que se renueve el plan" }))).toMatchObject({ state: "pending", activity: "Esperando que se renueve el plan", retryAt: at(30).toISOString() });
    const failed = appProject(app("failed"), card("failed", { error: "El build no pasó la revisión." }));
    expect(failed).toMatchObject({ state: "failed", activity: "No se completó: falló en «Construir y revisar la app»." });
    expect(shape(failed)[0]).toBe("Construir y revisar la app:failed");
  });
});

describe("Proyectos as a whole", () => {
  it("lists deliverables from every source and leaves out internal work, apps taken down and archived tasks", () => {
    const { videos, sources } = media();
    const tasks = new TaskStore(openMigratedDatabase(":memory:", workMigrations));
    tasks.create({ title: "Informe de ventas", request: "x", kind: "deliverable", budgetUsd: 5 }, at(1));
    tasks.create({ title: "fix(web): repeat button", request: "x", project: "jarvis", source: "build-chat", kind: "internal", budgetUsd: 0 }, at(2));
    tasks.create({ title: "Corregir el descuento", request: "x", project: "facturacion-demo", kind: "internal", budgetUsd: 5 }, at(3));
    const archived = tasks.create({ title: "Vieja", request: "x", kind: "deliverable", budgetUsd: 5 }, at(4));
    tasks.archive(archived.id, at(4));
    videos.create(BRIEF, "Lorenzo", at(5));
    const down = { id: 9, slug: "vieja", title: "App vieja", secret: "x", status: "stopped", request: "x", steps: [], links: [], version: 1, createdAt: at(0).toISOString(), updatedAt: at(6).toISOString(), purge: false } as App;
    const view = projectsView({ ...sources, tasks, apps: { list: () => [down], card: () => ({}) as AppCardData } }, true);
    expect(view.projects.map((project) => project.title).sort()).toEqual(["Informe de ventas", "Video para Instagram"]);
    expect(ProjectsView.safeParse(view).success).toBe(true);
  });

  it("always keeps what is in progress, and fills the rest with the newest finished ones", () => {
    const { pages, sources } = media();
    const tasks = new TaskStore(openMigratedDatabase(":memory:", workMigrations));
    const old = tasks.create({ title: "Pendiente desde hace mucho", request: "x", kind: "deliverable", budgetUsd: 5 }, at(0));
    for (let index = 0; index < 20; index++) {
      const page = pages.create({ slug: `p-${index}`, title: `Página ${index}`, brief: "x" }, at(1 + index));
      pages.publish(page.id, "<html></html>", at(1 + index));
    }
    const view = projectsView({ ...sources, tasks }, false);
    expect(view.runnerOnline).toBe(false);
    expect(view.projects[0]?.id).toBe(`task:${old.id}`);
    expect(view.projects.slice(1).map((project) => project.title)).toEqual(Array.from({ length: 20 }, (_, index) => `Página ${19 - index}`));
  });
});
