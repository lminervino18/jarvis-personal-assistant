import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AIGroup } from "./AIGroup.js";

describe("AIGroup", () => {
  it("renders selector options for Automatic, Claude, Codex, and Antigravity", () => {
    const html = renderToStaticMarkup(<AIGroup />);
    expect(html).toContain("Inteligencia artificial");
    expect(html).toContain("Automático");
    expect(html).toContain("Solo Claude");
    expect(html).toContain("Solo Codex");
    expect(html).toContain("Solo Antigravity");
    expect(html).toContain("Habilitar Claude");
    expect(html).toContain("Habilitar Codex");
    expect(html).toContain("Habilitar Antigravity");
  });
});
