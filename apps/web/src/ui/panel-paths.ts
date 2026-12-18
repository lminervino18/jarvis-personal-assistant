export type Panel = "jarvis" | "agenda" | "build" | "settings" | "transfers" | "publications" | "projects";

/** The app paths that open a section, including old names that still arrive from links and notifications. */
const PANEL_PATHS: Record<string, Panel> = {
  "/archivos": "transfers",
  "/transferencias": "transfers",
  "/creaciones": "publications",
  "/publicaciones": "publications",
  "/proyectos": "projects",
  "/trabajo": "jarvis",
  "/agenda": "agenda",
  "/construir": "build",
};

export function panelFor(path: string): Panel | undefined {
  return Object.hasOwn(PANEL_PATHS, path) ? PANEL_PATHS[path] : undefined;
}
