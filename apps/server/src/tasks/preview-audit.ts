import type { PublicationAudit } from "./task-store.js";

/** How many times in a row a review version goes back to the agents by itself before people see it. */
export const MAX_AUDIT_RETURNS = 2;
export const AUDIT_STALE_MS = 15 * 60_000;
const MAX_PROBLEMS = 24;

/** The start of a capture's file name: `390px` for a width, the view's own name otherwise. */
export const shotStem = (viewport: string) =>
  viewport
    .toLowerCase()
    .replace(/ px$/, "px")
    .replace(/[^a-z0-9]+/g, "-");

export interface AuditView {
  viewport: string;
  problems: string[];
}

export interface AuditVerdict {
  problems: string[];
  /** The agents get the captures and the problems and work again before anyone is asked to approve. */
  back: boolean;
  /** The site had never been opened in a browser: the agents built it without seeing it. */
  firstLook: boolean;
}

/** Each measured problem once, saying at which widths it showed when it was not at all of them. */
export function auditProblems(views: readonly AuditView[]): string[] {
  const widths = new Map<string, string[]>();
  for (const view of views) for (const problem of view.problems) widths.set(problem, [...(widths.get(problem) ?? []), view.viewport]);
  return [...widths].map(([problem, at]) => (at.length === views.length ? problem : `${problem} (a ${at.join(", ")})`)).slice(0, MAX_PROBLEMS);
}

/**
 * What happens with an audited review version, given the audits of the task's earlier versions (oldest
 * first): the first one always goes back, so the agents see what they built; later ones only with
 * measured problems, and never more than `MAX_AUDIT_RETURNS` times in a row.
 */
export function auditVerdict(views: readonly AuditView[], earlier: readonly PublicationAudit[]): AuditVerdict {
  const problems = auditProblems(views);
  const done = earlier.filter((audit) => audit.status === "done");
  const firstLook = done.length === 0;
  const last = done.findLastIndex((audit) => !audit.returned);
  const returns = done.length - 1 - last;
  return { problems, firstLook, back: firstLook || (problems.length > 0 && returns < MAX_AUDIT_RETURNS) };
}

export function auditNote(input: { url: string; folder: string; verdict: AuditVerdict; panel?: boolean }): string {
  const { problems, firstLook } = input.verdict;
  return [
    `Auditoría automática de la versión de revisión (${input.url}). La hizo el sistema abriendo el sitio en un navegador; no la escribió una persona.`,
    `Las capturas reales están en ${input.folder}/, un archivo por vista y posición (las de 390 px, 1440 px y, cuando están, las de «iphone-con-safari», tomadas con el motor de Safari, recorren toda la página). Si el sitio tiene más páginas, se abrió una por plantilla siguiendo los enlaces: sus capturas empiezan con «390-px-» y «1440-px-» y el nombre de la página. Abrilas con Read antes de tocar nada.`,
    ...(input.panel ? ["Las capturas «panel» muestran el panel de administración como lo ve una persona que entró con un enlace de acceso real y eligió su contraseña, en un celular de 390 px y en una computadora: es la primera vez que ese panel se ve con su base de datos. Revisá que cada pantalla se pueda usar con el pulgar, que los nombres y las ayudas se entiendan sin saber de sistemas y que no haya nada que no sea del cliente."] : []),
    problems.length > 0 ? `Problemas medidos, para corregir:\n${problems.map((problem) => `  · ${problem}`).join("\n")}` : "No se midieron problemas.",
    ...(firstLook
      ? ["Es la primera vez que el sitio se ve en un navegador. Revisá en las capturas la composición, la jerarquía, los espaciados, los cortes de texto, el contraste y que nada se pise en ningún ancho, y corregí lo que no esté a la altura. Si no hay nada que cambiar, decilo y no cambies nada."]
      : []),
    "Para quien revisa: lo que solo se comprueba viendo el sitio lo vuelve a medir la próxima auditoría sobre la versión nueva, con capturas nuevas. No es motivo para frenar ni para preguntar: revisá que la corrección sea razonable por construcción y que no rompa otra cosa.",
  ].join("\n");
}
