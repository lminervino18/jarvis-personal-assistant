import type { Project, ProjectsView } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import { phoneProjects } from "./phone-projects.js";

const NOW = new Date("2026-12-21T12:00:00Z");

function project(id: string, state: Project["state"], extra: Partial<Project> = {}): Project {
  return { id, kind: "task", title: `Proyecto ${id}`, state, activity: "x", steps: [], results: [], actions: [], createdAt: "2026-12-21T10:00:00Z", updatedAt: "2026-12-21T11:00:00Z", ...extra };
}

const view = (projects: Project[]): ProjectsView => ({ runnerOnline: true, projects });

describe("the Proyectos widget's list", () => {
  it("puts what needs the owner first, then what runs, then the latest that ended", () => {
    const panel = phoneProjects(view([project("a", "completed"), project("b", "running"), project("c", "waiting"), project("d", "failed")]), NOW);
    expect(panel.items.map((item) => item.id)).toEqual(["c", "b", "d", "a"]);
    expect(panel).toMatchObject({ active: 2, needsYou: 1, failed: 1, runnerOnline: true });
  });

  it("counts done steps of what is going on and leaves finished ones without a bar", () => {
    const steps = [
      { label: "a", state: "done" as const },
      { label: "b", state: "current" as const },
      { label: "c", state: "next" as const },
    ];
    const panel = phoneProjects(view([project("a", "running", { steps }), project("b", "completed", { steps })]), NOW);
    expect(panel.items[0]).toMatchObject({ id: "a", done: 1, total: 3 });
    expect(panel.items[1]).not.toHaveProperty("total");
  });

  it("drops what ended more than two days ago and keeps four at most", () => {
    const old = project("old", "failed", { updatedAt: "2026-12-10T10:00:00Z" });
    const many = ["1", "2", "3", "4", "5"].map((id) => project(id, "running"));
    expect(phoneProjects(view([old]), NOW)).toMatchObject({ items: [], failed: 0 });
    expect(phoneProjects(view(many), NOW)).toMatchObject({ active: 5 });
    expect(phoneProjects(view(many), NOW).items).toHaveLength(4);
  });
});
