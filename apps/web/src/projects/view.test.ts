import type { Project } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import { anyMoving, groupProjects, metaLine, retryLine, stateChanges } from "./view.js";

const now = new Date("2026-12-18T18:00:00Z");

function project(id: string, state: Project["state"], extra: Partial<Project> = {}): Project {
  return { id, kind: "video", title: id, state, activity: "x", steps: [], results: [], actions: [], createdAt: "2026-12-18T17:00:00Z", updatedAt: "2026-12-18T17:30:00Z", ...extra };
}

describe("project groups and lines", () => {
  it("keeps what is going on apart from what came out right and from what did not, with what needs him first", () => {
    const groups = groupProjects([project("a", "running"), project("b", "completed"), project("c", "failed"), project("d", "waiting"), project("e", "cancelled"), project("f", "paused"), project("g", "pending")]);
    expect(groups.active.map((item) => item.id)).toEqual(["d", "a", "f", "g"]);
    expect(groups.finished.map((item) => item.id)).toEqual(["b"]);
    expect(groups.unfinished.map((item) => item.id)).toEqual(["c", "e"]);
  });

  it("looks again often only while something is queued or working", () => {
    expect(anyMoving([project("a", "running")])).toBe(true);
    expect(anyMoving([project("a", "pending")])).toBe(true);
    expect(anyMoving([project("a", "waiting"), project("b", "paused"), project("c", "completed")])).toBe(false);
  });

  it("says what each project is and when it was asked for or finished", () => {
    expect(metaLine(project("a", "running"), now)).toBe("Video · pedido hoy 14:00");
    expect(metaLine(project("a", "completed", { kind: "page", finishedAt: "2026-12-17T21:00:00Z" }), now)).toBe("Página · terminado ayer 18:00");
    expect(metaLine(project("a", "failed", { kind: "task" }), now)).toBe("Trabajo · hoy 14:30");
  });

  it("says when a wait ends only while it is still ahead", () => {
    expect(retryLine(project("a", "pending", { retryAt: "2026-12-18T19:15:00Z" }), now)).toBe("Sigue sola hoy a las 16:15.");
    expect(retryLine(project("a", "pending", { retryAt: "2026-12-18T17:15:00Z" }), now)).toBeUndefined();
    expect(retryLine(project("a", "pending"), now)).toBeUndefined();
  });

  it("announces only the projects whose state changed", () => {
    expect(stateChanges([project("Reel", "running"), project("Página", "running")], [project("Reel", "completed"), project("Página", "running")])).toBe("Reel: Terminado");
  });
});
