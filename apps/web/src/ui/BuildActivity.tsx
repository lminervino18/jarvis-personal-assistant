import type { BuildChatMessage, BuildToolEvent } from "@jarvis/contracts";

const TOOL_STATUS: Record<BuildToolEvent["status"], string> = { running: "en curso", ok: "listo", error: "con error" };

/** One line for a run of the agent's actions: how many, how many files it edited, how many failed. */
export function activitySummary(items: BuildChatMessage[]): string {
  const actions = items.filter((item) => item.tool?.name !== "cambios").length;
  const changes = items.find((item) => item.tool?.name === "cambios");
  if (actions === 0 && changes) return changes.text;
  const files = new Set(items.flatMap((item) => (item.tool?.name === "cambios" ? [] : (item.tool?.files ?? []))));
  const failed = items.filter((item) => item.tool?.status === "error").length;
  const parts = [`${actions} ${actions === 1 ? "acción" : "acciones"}`];
  if (files.size > 0) parts.push(`${files.size} ${files.size === 1 ? "archivo editado" : "archivos editados"}`);
  if (failed > 0) parts.push(`${failed} con error`);
  return parts.join(" · ");
}

export type ThreadEntry = { kind: "message"; message: BuildChatMessage } | { kind: "activity"; key: number; items: BuildChatMessage[] };

/** The conversation with each run of consecutive actions folded into one block. */
export function groupThread(messages: BuildChatMessage[]): ThreadEntry[] {
  const entries: ThreadEntry[] = [];
  for (const message of messages) {
    const last = entries.at(-1);
    if (message.role !== "tool") entries.push({ kind: "message", message });
    else if (last?.kind === "activity") last.items.push(message);
    else entries.push({ kind: "activity", key: message.id, items: [message] });
  }
  return entries;
}

function ToolItem({ item }: { item: BuildChatMessage }) {
  const tool = item.tool;
  const status = tool?.status ?? "ok";
  const head = (
    <>
      <span className="build-tool-mark" data-status={status} aria-hidden="true" />
      <span className="build-tool-text">{item.text}</span>
      <span className="sr-only">, {TOOL_STATUS[status]}</span>
    </>
  );
  const files = tool?.files ?? [];
  if (!tool?.input && !tool?.output && files.length === 0) return <li className="build-tool">{head}</li>;
  return (
    <li className="build-tool">
      <details>
        <summary>{head}</summary>
        <div className="build-tool-detail">
          {tool?.input && (
            <pre className="build-tool-input">
              <code>{tool.input}</code>
            </pre>
          )}
          {files.length > 0 && (
            <ul className="build-tool-files">
              {files.map((file) => (
                <li key={file}>{file}</li>
              ))}
            </ul>
          )}
          {tool?.output && <pre className="build-tool-output">{tool.output}</pre>}
        </div>
      </details>
    </li>
  );
}

/**
 * A run of the agent's actions: while it runs, it is open and its title is the latest action; once it
 * ends it folds into a one-line summary that opens to each action, and each action to its command, its
 * files and what it printed.
 */
export function ActivityBlock({ items, live }: { items: BuildChatMessage[]; live: boolean }) {
  const summary = activitySummary(items);
  const failed = items.some((item) => item.tool?.status === "error");
  const latest = items.at(-1)?.text ?? "";
  return (
    <details className="build-activity surface" data-tone={live ? "cyan" : failed ? "orange" : undefined} open={live || undefined}>
      <summary>
        <span className="build-activity-title">{live ? latest : summary}</span>
        {live && <span className="build-activity-meta">{summary}</span>}
      </summary>
      <ol className="build-tools">
        {items.map((item) => (
          <ToolItem key={item.id} item={item} />
        ))}
      </ol>
    </details>
  );
}
