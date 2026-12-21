import type { Project, ProjectStep, ProjectsView } from "@jarvis/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectsScreen } from "./ProjectsScreen.js";

const now = new Date("2026-12-18T18:00:00Z");

const steps = (...states: ProjectStep["state"][]): ProjectStep[] => states.map((state, index) => ({ label: ["Preparar el guion", "Grabar la voz", "Armar el video", "Revisar el video"][index]!, state }));

function project(id: string, title: string, state: Project["state"], extra: Partial<Project> = {}): Project {
  return { id, kind: "video", title, state, activity: "x", steps: [], results: [], actions: [], createdAt: "2026-12-18T17:00:00Z", updatedAt: "2026-12-18T17:30:00Z", ...extra };
}

const reel = project("video:a", "Video para Instagram", "running", { activity: "Está grabando la narración.", steps: steps("done", "current", "next", "next") });
const report = project("task:b", "Informe de ventas", "waiting", {
  kind: "task",
  activity: "Necesita que le contestes una pregunta.",
  question: "¿Qué meses entran?",
  steps: [
    { label: "Planear el trabajo", state: "current" },
    { label: "Hacer el trabajo", state: "next" },
  ],
  actions: ["cancel"],
});
const landing = project("task:c", "Landing del club", "pending", { kind: "task", activity: "En cola.", actions: ["stop"], steps: [{ label: "Planear el trabajo", state: "current" }] });
const failed = project("edit:d", "Reel del asado", "failed", { kind: "edit", activity: "No encontré caras para encuadrar.", steps: [{ label: "Preparar las tomas", state: "failed" }] });
const broken = project("task:e", "Migrar la planilla", "failed", { kind: "task", activity: "Claude no estuvo disponible en ninguno de los intentos.", actions: ["retry"] });
const page = project("page:f", "Cena del viernes", "completed", {
  kind: "page",
  activity: "Está online.",
  steps: [{ label: "Escribir la página", state: "done" }],
  results: [{ label: "Abrir página", url: "https://p.example.test/cena" }],
  finishedAt: "2026-12-18T16:00:00Z",
});
const video = project("video:g", "Torneo del sábado", "completed", {
  activity: "Listo: dura 0:12.",
  results: [
    { label: "Ver video", url: "/api/videos/g/v/1/watch" },
    { label: "Descargar", url: "/api/attachments/11111111-1111-4111-8111-111111111111", download: true },
  ],
});

const view: ProjectsView = { runnerOnline: true, projects: [reel, report, landing, failed, broken, page, video] };
const render = (extra: Partial<Parameters<typeof ProjectsScreen>[0]> = {}) => renderToStaticMarkup(<ProjectsScreen onClose={() => {}} initial={view} now={now} {...extra} />);

describe("Proyectos", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("gives every section a toggle that starts open", () => {
    const html = render();
    expect(html.match(/class="project-group-toggle" aria-expanded="true"/g)).toHaveLength(3);
    expect(html).not.toContain(` hidden=""`);
  });

  it("keeps folded the sections the owner folded before", () => {
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(["finished", "unfinished"]), setItem: () => {} });
    const html = render();
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(2);
    expect(html.match(/<ul class="project-list" id="[^"]+" hidden="">/g)).toHaveLength(2);
    expect(html).toMatch(/Terminados <span>2<\/span>/);
  });

  it("separates what is going on, what did not come out and what is finished, in that order", () => {
    const html = render();
    const order = ["En curso", "Informe de ventas", "Video para Instagram", "Landing del club", "No se completaron", "Reel del asado", "Migrar la planilla", "Terminados", "Cena del viernes", "Torneo del sábado"].map((text) => html.indexOf(text));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toMatch(/En curso <span>3<\/span>/);
  });

  it("shows every state with a word, a glyph and a tone", () => {
    const html = render();
    for (const [label, tone] of [
      ["En curso", "cyan"],
      ["Te necesita", "orange"],
      ["En espera", "gray"],
      ["Falló", "red"],
      ["Terminado", "green"],
    ]) {
      expect(html).toMatch(new RegExp(`<span class="project-badge" data-tone="${tone}"><svg[^>]*>.*?</svg>${label}</span><small>`));
    }
  });

  it("lists the steps with what is done, what is going on and what is left, without percentages", () => {
    const html = render();
    expect(html).toContain('<li data-state="done"><span class="project-mark" aria-hidden="true"><svg');
    expect(html).toContain('<span class="project-step-label">Grabar la voz</span><span class="sr-only">: en curso</span>');
    expect(html).toContain('<span class="project-step-label">Preparar las tomas</span><span class="sr-only">: falló acá</span>');
    expect(html).not.toMatch(/\d\s?%/);
  });

  it("keeps a finished project short: what came out and the result to open, without its steps", () => {
    const html = render();
    const finished = html.slice(html.indexOf("Terminados"));
    expect(finished).not.toContain("project-steps");
    expect(finished).toContain('href="https://p.example.test/cena" aria-label="Abrir página: Cena del viernes" target="_blank" rel="noopener noreferrer"');
    expect(finished).toContain('href="/api/attachments/11111111-1111-4111-8111-111111111111" aria-label="Descargar: Torneo del sábado" download=""');
    expect(finished).toContain("Página · terminado hoy 13:00");
  });

  it("asks the question a project waits on right there, with a box to answer it", () => {
    const html = render();
    expect(html).toMatch(/<form class="project-question"><label for="[^"]+">¿Qué meses entran\?<\/label><textarea/);
    expect(html).toMatch(/<button type="submit" class="tone-pill" data-tone="orange" disabled="">Responder<\/button>/);
  });

  it("offers only the actions the server allows, and never approving or rejecting", () => {
    const html = render();
    expect(html.match(/aria-label="(?:Detener|Reanudar|Reintentar|Cancelar) [^"]+"/g)).toEqual(['aria-label="Cancelar Informe de ventas"', 'aria-label="Detener Landing del club"', 'aria-label="Reintentar Migrar la planilla"']);
    expect(html).not.toMatch(/Aprobar|Rechazar/);
  });

  it("warns when the runner is down and a job or an app waits for it", () => {
    expect(render({ initial: { ...view, runnerOnline: false } })).toContain("El ejecutor de agentes no responde");
    expect(render({ initial: { runnerOnline: false, projects: [reel, page] } })).not.toContain("El ejecutor de agentes no responde");
  });

  it("has Listo on the phone and none embedded in the sidebar layout, and says what will show up here", () => {
    expect(render()).toContain(">Listo</button>");
    expect(render({ embedded: true })).not.toContain(">Listo</button>");
    expect(render({ initial: { runnerOnline: true, projects: [] } })).toContain("Todavía no le encargaste nada");
  });
});
