import type { EditCard, VideoCard } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import type { App } from "../apps/app-store.js";
import type { Task } from "../tasks/task-store.js";
import { workItem, workItems, type WorkSources } from "./work-glance.js";

const NOW = new Date("2026-12-15T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

function task(overrides: Partial<Task>): Task {
  return { id: "t1", title: "Arreglar el formulario", kind: "deliverable", status: "running", phase: "execute", createdAt: minutesAgo(5), updatedAt: minutesAgo(1), ...overrides } as Task;
}

function app(overrides: Partial<App>): App {
  return {
    id: 7, title: "Lista de compras", status: "building", createdAt: minutesAgo(3), updatedAt: minutesAgo(1),
    steps: [{ text: "Armar la base", status: "completed" }, { text: "Pantallas", status: "in_progress" }, { text: "Revisar", status: "pending" }],
    ...overrides,
  } as App;
}

function sources(parts: { tasks?: Task[]; videos?: VideoCard[]; edits?: EditCard[]; apps?: App[] }): WorkSources {
  return {
    tasks: { list: () => parts.tasks ?? [] },
    videos: {
      list: () => (parts.videos ?? []).map((card) => ({ id: card.videoId, createdAt: minutesAgo(4), updatedAt: minutesAgo(1) })),
      card: (id) => parts.videos?.find((card) => card.videoId === id),
    },
    edits: {
      list: () => (parts.edits ?? []).map((card) => ({ id: card.editId, createdAt: minutesAgo(2), updatedAt: minutesAgo(1) })),
      card: (id) => parts.edits?.find((card) => card.editId === id),
    },
    apps: { list: () => parts.apps ?? [] },
  };
}

const video = { kind: "video", videoId: "v1", version: 1, title: "Resumen del viaje", status: "render", progress: 0.4 } as VideoCard;
const edit = { kind: "edit", editId: "e1", version: 1, title: "Gol del sábado", status: "analyze", progress: 0.1 } as EditCard;

describe("workItems", () => {
  it("lists each long process with its stage, newest first", () => {
    const items = workItems(sources({ tasks: [task({})], videos: [video], edits: [edit], apps: [app({})] }), NOW);
    expect(items.map((item) => item.ref)).toEqual(["edit:e1", "app:7", "video:v1", "task:t1"]);
    expect(items.find((item) => item.kind === "task")?.content).toEqual({ stage: "Trabajando", state: "working", symbol: "gearshape.2", link: "/proyectos" });
    expect(items.find((item) => item.kind === "video")?.content).toEqual({ stage: "Armando el video", state: "working", progress: 0.4, symbol: "film", link: "/" });
    expect(items.find((item) => item.kind === "app")?.content).toEqual({ stage: "Construyendo", state: "working", done: 1, total: 3, symbol: "square.grid.2x2", link: "/creaciones" });
  });

  it("leaves out internal tasks such as Construir's publications, which have their own activity", () => {
    expect(workItems(sources({ tasks: [task({ kind: "internal" })] }), NOW)).toEqual([]);
  });

  it("keeps a finished process for a few minutes so its activity shows the end", () => {
    const done = task({ status: "accepted", updatedAt: minutesAgo(2) });
    const old = task({ id: "t2", status: "failed", updatedAt: minutesAgo(30) });
    expect(workItems(sources({ tasks: [done, old] }), NOW)).toEqual([expect.objectContaining({ ref: "task:t1", content: { stage: "Terminado", state: "done", symbol: "gearshape.2", link: "/proyectos" } })]);
  });

  it("drops a process that stopped moving long ago and apps that are only being stopped", () => {
    const stuck = task({ updatedAt: minutesAgo(13 * 60) });
    expect(workItems(sources({ tasks: [stuck], apps: [app({ status: "stopped" })] }), NOW)).toEqual([]);
  });

  it("finds one process by its ref", () => {
    const all = sources({ videos: [{ ...video, status: "failed" }] });
    expect(workItem(all, "video:v1", NOW)?.content).toEqual({ stage: "Falló", state: "failed", progress: 0.4, symbol: "film", link: "/" });
    expect(workItem(all, "video:otro", NOW)).toBeUndefined();
  });
});
