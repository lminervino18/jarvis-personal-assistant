import { describe, expect, it } from "vitest";
import { panelFor } from "./panel-paths.js";

describe("section paths", () => {
  it("opens Proyectos from its path, sends the old Trabajo links to the chat and ignores unknown paths", () => {
    expect(panelFor("/proyectos")).toBe("projects");
    expect(panelFor("/trabajo")).toBe("jarvis");
    expect(panelFor("/creaciones")).toBe("publications");
    expect(panelFor("/otra")).toBeUndefined();
    expect(panelFor("/")).toBeUndefined();
  });
});
