import type { BuildActivityContent } from "./live-activities.js";
import type { WorkItem, WorkKind } from "./work-glance.js";

/** The colors the iPhone's widgets know. */
export type PanelTint = "cyan" | "orange" | "red" | "green";

/** What the Home Screen's «Agentes» widget shows; the iPhone app draws exactly these fields, from build 53 on. */
export interface PhonePanel {
  label: string;
  symbol: string;
  tint: PanelTint;
  headline: string;
  detail: string;
  done?: number;
  total?: number;
  /** From 0 to 1, when the process measures it instead of counting steps. */
  progress?: number;
  /** The JARVIS path a tap opens. */
  link: string;
  /** Something is under way, so the widget looks again sooner. */
  working: boolean;
}

const KIND_LABEL: Record<WorkKind, string> = { task: "Tarea", video: "Video", edit: "Edición", app: "App" };
const BUILD_REQUEST = "Trabajando en tu pedido";

/** Construir while it works; otherwise the newest long process still working; otherwise a quiet panel. */
export function phonePanel(build: BuildActivityContent | undefined, work: readonly WorkItem[]): PhonePanel {
  if (build && !buildFinished(build)) return buildPanel(build);
  const process = work.find((item) => item.content.state === "working");
  if (process) return processPanel(process);
  return { label: "Agentes", symbol: "checkmark.circle.fill", tint: "green", headline: "Tranquilo", detail: "Nada en curso.", link: build ? "/construir" : "/", working: false };
}

function publishing(build: BuildActivityContent): boolean {
  return build.publication === "queued" || build.publication === "running";
}

function buildFinished(build: BuildActivityContent): boolean {
  return build.status === "idle" && !publishing(build);
}

function buildPanel(build: BuildActivityContent): PhonePanel {
  const look = buildLook(build);
  return { label: "Construir", ...look, ...(build.total > 0 ? { done: build.done, total: build.total } : {}), link: "/construir", working: true };
}

function buildLook(build: BuildActivityContent): Pick<PhonePanel, "symbol" | "tint" | "headline" | "detail"> {
  if (publishing(build)) return { symbol: "arrow.up.circle.fill", tint: "cyan", headline: "Publicando", detail: "Pasó la revisión: lo estoy subiendo." };
  const activity = build.activity || BUILD_REQUEST;
  switch (build.status) {
    case "working":
      return { symbol: "hammer.fill", tint: "cyan", headline: "Trabajando", detail: activity };
    case "queued":
      return { symbol: "clock.fill", tint: "cyan", headline: "En cola", detail: BUILD_REQUEST };
    case "waiting":
      return { symbol: "pause.circle.fill", tint: "orange", headline: "En pausa", detail: BUILD_REQUEST };
    case "offline":
      return { symbol: "wifi.exclamationmark", tint: "orange", headline: "Reconectando", detail: "Se cortó el contacto con el agente; sigue solo cuando vuelve." };
    default:
      return build.publication === "failed"
        ? { symbol: "exclamationmark.triangle.fill", tint: "red", headline: "No se publicó", detail: "La publicación falló: te lo cuento en Construir." }
        : { symbol: "checkmark.circle.fill", tint: "green", headline: build.publication === "published" ? "Publicado" : "Listo", detail: BUILD_REQUEST };
  }
}

function processPanel(item: WorkItem): PhonePanel {
  const { content } = item;
  return {
    label: KIND_LABEL[item.kind],
    symbol: content.symbol ?? "gearshape.2",
    tint: "cyan",
    headline: content.stage,
    detail: item.title,
    ...(content.done !== undefined && content.total ? { done: content.done, total: content.total } : {}),
    ...(content.progress !== undefined ? { progress: content.progress } : {}),
    link: content.link ?? "/",
    working: true,
  };
}
