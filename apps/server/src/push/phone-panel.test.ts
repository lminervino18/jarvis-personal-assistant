import { describe, expect, it } from "vitest";
import { phonePanel } from "./phone-panel.js";
import type { WorkItem } from "./work-glance.js";

const video: WorkItem = { ref: "video:v1", kind: "video", title: "Resumen de la semana", startedAt: "2026-12-18T10:00:00Z", content: { stage: "Armando el video", state: "working", progress: 0.4, symbol: "film", link: "/" } };

describe("the Agentes widget's panel", () => {
  it("shows Construir while it works, as its Live Activity does", () => {
    expect(phonePanel({ status: "working", activity: "", done: 0, total: 0 }, [video])).toEqual({ label: "Construir", symbol: "hammer.fill", tint: "cyan", headline: "Trabajando", detail: "Trabajando en tu pedido", link: "/construir", working: true });
    expect(phonePanel({ status: "idle", activity: "", done: 3, total: 3, publication: "running" }, [])).toMatchObject({ headline: "Publicando", symbol: "arrow.up.circle.fill", done: 3, total: 3 });
    expect(phonePanel({ status: "waiting", activity: "", done: 1, total: 4 }, [])).toMatchObject({ headline: "En pausa", tint: "orange" });
  });

  it("shows the newest process still working when Construir rests", () => {
    expect(phonePanel({ status: "idle", activity: "", done: 0, total: 0 }, [{ ...video, content: { ...video.content, state: "done" } }, video])).toEqual({
      label: "Video",
      symbol: "film",
      tint: "cyan",
      headline: "Armando el video",
      detail: "Resumen de la semana",
      progress: 0.4,
      link: "/",
      working: true,
    });
  });

  it("says all is quiet when nothing works", () => {
    expect(phonePanel({ status: "idle", activity: "", done: 2, total: 2, publication: "published" }, [])).toEqual({ label: "Agentes", symbol: "checkmark.circle.fill", tint: "green", headline: "Tranquilo", detail: "Nada en curso.", link: "/construir", working: false });
    expect(phonePanel(undefined, [])).toMatchObject({ headline: "Tranquilo", link: "/" });
  });
});
