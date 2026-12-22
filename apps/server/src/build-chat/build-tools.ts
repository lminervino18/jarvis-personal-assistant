import { isAbsolute, relative } from "node:path";
import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { redact } from "../ops/server-ops.js";
import type { BuildToolDetail } from "./build-chat-store.js";

const ACTIVITY: Record<string, string> = {
  Read: "Leyendo el código…",
  Glob: "Buscando en el código…",
  Grep: "Buscando en el código…",
  Edit: "Escribiendo el cambio…",
  MultiEdit: "Escribiendo el cambio…",
  Write: "Escribiendo el cambio…",
  NotebookEdit: "Escribiendo el cambio…",
  WebSearch: "Buscando en internet…",
  WebFetch: "Leyendo una página…",
  mcp__jarvis__publicar: "Mandándolo a publicar…",
  mcp__jarvis__pasos: "Ordenando los pasos…",
  mcp__jarvis__servidor: "Mirando el servidor…",
  mcp__jarvis__preguntar: "Preguntándote algo…",
  mcp__jarvis__secreto: "Pidiéndote un dato secreto…",
  mcp__jarvis__repositorio: "Trayendo otro repositorio…",
  AskUserQuestion: "Preguntándote algo…",
};

const CHECKS = /pnpm|vitest|tsc|eslint|npm test/;

/** What the agent is doing, in the owner's words: never a path, a command or code. */
export function describeTool(name: string, input: Record<string, unknown>): string {
  if (name === "Bash") return CHECKS.test(String(input.command ?? "")) ? "Corriendo los chequeos…" : "Probando en la terminal…";
  if (name === "Agent" || name === "Task") return input.subagent_type === "revisor" ? "El revisor está mirando el cambio…" : "Investigando con un subagente…";
  return ACTIVITY[name] ?? "Trabajando…";
}

/** Tools whose use means the request changes code: the turn is real work, not a question. */
export const WRITING_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/** Tools that never show in the activity: the question shows as a message and the steps as the bar. */
const QUIET_TOOLS = new Set(["mcp__jarvis__preguntar", "mcp__jarvis__secreto", "mcp__jarvis__pasos", "mcp__jarvis__nombre", "TodoWrite", "AskUserQuestion"]);

/** Tools whose result is worth keeping, cut short: what a command printed, what a subagent or the server answered. */
const KEEPS_OUTPUT = new Set(["Bash", "Agent", "Task", "mcp__jarvis__publicar", "mcp__jarvis__servidor", "mcp__jarvis__repositorio"]);

const MAX_INPUT = 400;
const MAX_OUTPUT = 4_000;
const MAX_ERROR = 1_500;

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const tail = (text: string, max: number) => (text.length > max ? `…${text.slice(-(max - 1))}` : text);

function shortPath(value: unknown, cwd: string): string {
  const path = String(value ?? "");
  if (!isAbsolute(path)) return path;
  const inside = relative(cwd, path);
  return inside && !inside.startsWith("..") ? inside : path;
}

function line(text: string, input?: string, files?: string[]): { text: string; tool: Omit<BuildToolDetail, "name" | "status"> } {
  return { text: cut(text, 200), tool: { ...(input ? { input: cut(redact(input), MAX_INPUT) } : {}), ...(files ? { files } : {}) } };
}

/** One line for the activity, with the path, command or search it touched; undefined for tools that never show. */
export function toolLine(name: string, input: Record<string, unknown>, cwd: string): { text: string; tool: Omit<BuildToolDetail, "name" | "status"> } | undefined {
  if (QUIET_TOOLS.has(name)) return undefined;
  const path = shortPath(input.file_path ?? input.notebook_path ?? input.path, cwd);
  switch (name) {
    case "Read":
      return line(`Lee ${path}`);
    case "Write":
      return line(`Escribe ${path}`, undefined, [path]);
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return line(`Edita ${path}`, undefined, [path]);
    case "Glob":
      return line(`Busca archivos ${String(input.pattern ?? "")}`);
    case "Grep":
      return line(`Busca «${cut(String(input.pattern ?? ""), 80)}»${path ? ` en ${path}` : ""}`);
    case "Bash": {
      const command = String(input.command ?? "");
      const said = typeof input.description === "string" && input.description.trim() ? input.description.trim() : undefined;
      return line(CHECKS.test(command) ? `Corre los chequeos${said ? `: ${said}` : ""}` : (said ?? "Corre un comando"), command);
    }
    case "Agent":
    case "Task":
      return line(input.subagent_type === "revisor" ? "El revisor revisa el cambio" : `Subagente: ${cut(String(input.description ?? "investiga"), 120)}`);
    case "WebSearch":
      return line(`Busca en internet «${cut(String(input.query ?? ""), 120)}»`);
    case "WebFetch":
      return line("Lee una página", String(input.url ?? ""));
    case "mcp__jarvis__publicar":
      return line(`Publica «${cut(String(input.commitTitle ?? ""), 100)}»${typeof input.repositorio === "string" ? ` en ${cut(input.repositorio, 80)}` : ""}`);
    case "mcp__jarvis__repositorio":
      return line(`Abre el repositorio ${cut(String(input.repo ?? ""), 120)}`);
    case "mcp__jarvis__servidor":
      return line(`Servidor: ${String(input.accion ?? "")}${input.servicio ? ` ${String(input.servicio)}` : ""}`, typeof input.sql === "string" ? input.sql : typeof input.comando === "string" ? input.comando : undefined);
    default:
      return line(name.replace(/^mcp__\w+__/, ""));
  }
}

/** The text of a tool result, which comes as a string or as content blocks. */
export function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block: { type?: string; text?: unknown }) => (block?.type === "text" && typeof block.text === "string" ? block.text : "")).filter(Boolean).join("\n");
}

/** What of a tool's result the owner gets to expand: the end of a command's output, or the error. Never secrets. */
export function toolOutput(name: string, content: unknown, failed: boolean): string | undefined {
  if (!failed && !KEEPS_OUTPUT.has(name)) return undefined;
  const text = resultText(content).trim();
  if (!text) return undefined;
  return tail(redact(text), failed ? MAX_ERROR : MAX_OUTPUT);
}

const ALWAYS_BACKGROUND = new Set(["Monitor", "ScheduleWakeup", "CronCreate", "Workflow", "RemoteTrigger"]);
const FOREGROUND_ONLY =
  "En Construir todo corre en primer plano: pasá run_in_background: false (para comandos largos, un timeout de hasta 600000 ms) y no uses Monitor, ScheduleWakeup ni tareas en segundo plano. Cuando el turno termina nadie te despierta, y el aviso de una tarea de fondo llega con la conexión de permisos cerrada («Stream closed»).";
const SUBAGENT_MODELS = new Set(["sonnet", "haiku"]);

/** Whether the call leaves work for after the turn: background commands, remote subagents, monitors, schedules. */
export function runsInBackground(tool: string, input: Record<string, unknown>): boolean {
  if (ALWAYS_BACKGROUND.has(tool)) return true;
  if (tool === "Bash") return input.run_in_background === true;
  if (tool === "Agent" || tool === "Task") return input.isolation === "remote";
  return false;
}

/**
 * Says yes to every permission the session asks for, except to work that outlives the turn: a task
 * that finishes after the turn's end reaches the session through a permission channel the SDK has
 * already closed, and every tool it then calls fails with «Stream closed» (2026-12-03). Subagents,
 * which the SDK starts in the background by default, run in the foreground, and only on Sonnet or Haiku.
 */
export const allowEverything: CanUseTool = async (tool, input) => {
  if (runsInBackground(tool, input)) return { behavior: "deny", message: FOREGROUND_ONLY };
  if (tool !== "Agent" && tool !== "Task") return { behavior: "allow", updatedInput: input };
  const { model, ...rest } = input;
  return { behavior: "allow", updatedInput: { ...rest, ...(typeof model === "string" && SUBAGENT_MODELS.has(model) ? { model } : {}), run_in_background: false } };
};
