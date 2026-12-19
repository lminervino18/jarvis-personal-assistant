import type { ProjectState, ProjectStep } from "@jarvis/contracts";

const MAX_SENTENCE = 240;

/** The first sentence of a text, on one line and short enough for the line under a project's name. */
export function sentence(text: string): string {
  const line = text.trim().split("\n")[0]!.trim();
  const first = /^.+?[.!?](?=\s|$)/.exec(line)?.[0] ?? line;
  return first.length > MAX_SENTENCE ? `${first.slice(0, MAX_SENTENCE - 1).trimEnd()}…` : first;
}

/** The steps of a project that is on step `index` (the number of steps once all are done). */
export function stepsAt(labels: readonly string[], index: number, state: ProjectState): ProjectStep[] {
  const here = state === "failed" ? "failed" : state === "cancelled" || state === "paused" ? "stopped" : "current";
  return labels.map((label, at) => ({ label, state: at < index ? "done" : at > index ? "next" : here }));
}
