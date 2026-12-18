import type { Project, ProjectStep, ProjectsView } from "@jarvis/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProjectsScreen } from "./ProjectsScreen.js";

const now = new Date("2026-12-18T18:00:00Z");

function step(kind: ProjectStep["kind"], round: number, state: ProjectStep["state"], extra: Partial<ProjectStep> = {}): ProjectStep {
  return { id: `${kind}-${round}`, kind, round, state, current: false, models: [], findings: [], changes: [], files: [], links: [], checks: [], attempts: [], ...extra };
}

function project(id: string, title: string, state: Project["state"], steps: ProjectStep[], extra: Partial<Project> = {}): Project {
  return { id, kind: "task", ref: 1, title, state, paused: false, createdAt: "2026-12-18T17:00:00Z", updatedAt: "2026-12-18T17:30:00Z", steps, approvals: [], history: [], actions: [], ...extra };
}

const plan = step("plan", 1, "completed", {
  startedAt: "2026-12-18T17:00:00Z",
  endedAt: "2026-12-18T17:02:00Z",
  summary: "Que el informe sume las ventas por mes",
  outcome: "Plan listo con criterios de aceptación.",
  models: ["claude-sonnet-5-5"],
  findings: [{ text: "Suma por mes" }],
  attempts: [{ state: "completed", startedAt: "2026-12-18T17:00:00Z", endedAt: "2026-12-18T17:02:00Z" }],
});

const running = project("task:a", "Informe de ventas", "running", [
  plan,
  step("execute", 1, "running", { current: true, startedAt: "2026-12-18T17:05:00Z", attempts: [{ state: "running", startedAt: "2026-12-18T17:05:00Z" }] }),
  step("review", 1, "pending"),
], { actions: ["stop", "cancel"] });

const failed = project("task:b", "Migrar la base", "failed", [
  plan,
  step("execute", 1, "failed", {
    current: true,
    startedAt: "2026-12-18T16:00:00Z",
    attempts: [
      { state: "failed", startedAt: "2026-12-18T16:00:00Z", endedAt: "2026-12-18T16:01:00Z", errorCode: "timeout", error: "tiempo" },
      { state: "failed", startedAt: "2026-12-18T16:02:00Z", endedAt: "2026-12-18T16:03:00Z", errorCode: "timeout", error: "tiempo" },
    ],
  }),
], { ref: 2, error: "timeout: tiempo", actions: ["retry"] });

const blocked = project("task:c", "Bot de turnos", "blocked", [plan, step("plan", 2, "blocked", { current: true }), step("execute", 1, "pending")], {
  ref: 3,
  blocker: { kind: "question", message: "¿Qué horario usa el consultorio?" },
  actions: ["cancel"],
});

const pending = project("task:d", "Landing", "pending", [step("plan", 1, "pending", { current: true })], { ref: 4, actions: ["stop", "cancel"] });

const done = project("task:e", "Corregir el descuento", "completed", [
  plan,
  step("execute", 1, "completed", {
    summary: "Corregí la fórmula",
    files: [{ name: "CHANGES.md", note: "resumen", url: "/api/tasks/5/files?path=CHANGES.md" }],
    links: [{ label: "Ver cambios", url: "/api/tasks/5/diff" }],
    checks: [{ command: "node --test", exitCode: 0, summary: "pruebas en verde" }],
    attempts: [{ state: "completed", startedAt: "2026-12-18T15:00:00Z" }],
  }),
  step("review", 1, "completed", { findings: [{ text: "1000 con 10 % da 1089", status: "pass", evidence: "resultado: 1089" }], attempts: [{ state: "completed", startedAt: "2026-12-18T15:10:00Z" }] }),
], {
  ref: 5,
  finishedAt: "2026-12-18T15:20:00Z",
  result: { summary: "Listo el descuento", url: "/api/tasks/5/files?path=CHANGES.md", links: [], files: [{ name: "CHANGES.md", url: "/api/tasks/5/files?path=CHANGES.md" }] },
  history: [
    { id: 1, at: "2026-12-18T15:00:00Z", kind: "created", text: "Tarea creada" },
    { id: 2, at: "2026-12-18T15:20:00Z", kind: "ready", text: "La tarea #5 está lista para revisar." },
  ],
});

const cancelled = project("task:f", "Idea vieja", "cancelled", [plan, step("execute", 1, "cancelled", { current: true })], { ref: 6 });

const view: ProjectsView = { runnerOnline: true, projects: [running, failed, blocked, pending, done, cancelled] };
const render = (extra: Partial<Parameters<typeof ProjectsScreen>[0]> = {}) => renderToStaticMarkup(<ProjectsScreen onClose={() => {}} initial={view} now={now} {...extra} />);

describe("Proyectos", () => {
  it("shows every state with a word, a glyph and a tone", () => {
    const html = render();
    for (const [label, tone] of [
      ["En ejecución", "cyan"],
      ["Fallido", "red"],
      ["Bloqueado", "orange"],
      ["Pendiente", "gray"],
      ["Completado", "green"],
      ["Cancelado", "gray"],
    ]) {
      expect(html).toMatch(new RegExp(`<span class="project-badge" data-tone="${tone}"><svg[^>]*>.*?</svg>${label}</span>`));
    }
    expect(html).toContain("Trabajando: Ejecutar");
    expect(html).toContain("Falló en Ejecutar");
    expect(html).toContain("¿Qué horario usa el consultorio?");
    expect(html).toContain("Contestale a JARVIS en el chat y sigue sola.");
  });

  it("counts steps without percentages and marks the current one", () => {
    const html = render();
    expect(html).toContain("1 de 3 pasos");
    expect(html).toContain("3 de 3 pasos");
    expect(html).not.toMatch(/\d+\s?%(?! d)/);
    expect(html.match(/aria-current="step"/g)?.length).toBe(5);
    expect(html).toContain("Paso actual");
  });

  it("opens active projects, keeps finished ones closed, and hides each step's details until asked", () => {
    const html = render();
    expect(html.match(/class="set-toggle" aria-expanded="true"/g)).toHaveLength(3);
    expect(html.match(/class="set-toggle" aria-expanded="false"/g)).toHaveLength(3);
    expect(html).toMatch(/<button type="button" class="project-step-head" aria-expanded="false" aria-controls="[^"]+">/);
    expect(html).toMatch(/class="project-step-body" hidden="">.*?<h4>Qué se hizo<\/h4>/);
    for (const title of ["Herramienta", "Archivos y links", "Pruebas", "Criterios revisados", "Error y recuperación", "Intentos"]) expect(html).toContain(`<h4>${title}</h4>`);
    expect(html).toContain("Agente planificador · claude-sonnet-5-5");
    expect(html).toContain("No se reintenta sola: podés reintentarla desde acá y sigue desde este paso.");
    expect(html).toContain("<li>Fallido · Hoy 13:00 · Se pasó del tiempo: tiempo</li>");
    expect(html).toContain("0 de 1 paso<");
    expect(html).not.toMatch(/<button[^>]*class="project-step-head"[^>]*>(?:(?!<\/button>).)*Revisar(?:(?!<\/button>).)*Pendiente/);
  });

  it("offers only the actions the server allows, and the result to open", () => {
    const html = render();
    expect(html.match(/aria-label="Detener [^"]+"/g)).toEqual(['aria-label="Detener Informe de ventas"', 'aria-label="Detener Landing"']);
    expect(html.match(/aria-label="Reintentar [^"]+"/g)).toEqual(['aria-label="Reintentar Migrar la base"']);
    expect(html).toContain('href="/api/tasks/5/files?path=CHANGES.md" target="_blank" rel="noopener noreferrer" aria-label="Abrir el resultado de Corregir el descuento"');
    expect(html).toContain("Historial (2)");
    expect(html.match(/aria-label="Cancelar [^"]+"/g)).toEqual(['aria-label="Cancelar Informe de ventas"', 'aria-label="Cancelar Bot de turnos"', 'aria-label="Cancelar Landing"']);
    expect(html).not.toContain("Aprobar");
  });

  it("answers an approval from here and sends a question to the chat", () => {
    const approval = project("task:g", "Deploy a staging", "blocked", [plan, step("execute", 2, "blocked", { current: true })], {
      ref: 7,
      blocker: { kind: "approval", message: "Desplegar a staging", approvalId: "00000000-0000-4000-8000-000000000001" },
      approvals: [{ description: "Desplegar a staging", status: "pending", requestedAt: "2026-12-18T17:40:00Z" }],
      actions: ["approve", "reject", "cancel"],
    });
    const html = render({ initial: { runnerOnline: true, projects: [approval, blocked, done] } });
    expect(html.match(/aria-label="(?:Aprobar|Rechazar|Cancelar) [^"]+"/g)).toEqual([
      'aria-label="Aprobar Deploy a staging"',
      'aria-label="Rechazar Deploy a staging"',
      'aria-label="Cancelar Deploy a staging"',
      'aria-label="Cancelar Bot de turnos"',
    ]);
    expect(html).toContain("Aprobalo o rechazalo desde acá o desde la tarjeta de la tarea en el chat.");
    expect(html.match(/>Abrir el chat</g)).toHaveLength(1);
    expect(html).toContain('aria-label="Abrir el chat para contestar la pregunta de Bot de turnos"');
  });

  it("warns when the runner is down and something waits for it", () => {
    expect(render({ initial: { ...view, runnerOnline: false } })).toContain("El ejecutor de agentes no responde");
    expect(render({ initial: { runnerOnline: false, projects: [done] } })).not.toContain("El ejecutor de agentes no responde");
  });

  it("has Listo on the phone and none embedded in the sidebar layout", () => {
    expect(render()).toContain(">Listo</button>");
    expect(render({ embedded: true })).not.toContain(">Listo</button>");
    expect(render({ initial: { runnerOnline: true, projects: [] } })).toContain("Todavía no hay proyectos");
  });
});
