import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { AgentRunRequest } from "./agent-backend.js";

const exec = promisify(execFile);
type ToolOutput = { success: boolean; contentItems: ({ type: "inputText"; text: string } | { type: "inputImage"; imageUrl: string })[]; exitCode?: number; recoverable?: boolean };
type Tool = { name: string; description: string; inputSchema: Record<string, unknown>; invoke(args: unknown): Promise<ToolOutput> };
const reply = (success: boolean, text: string): ToolOutput => ({ success, contentItems: [{ type: "inputText", text: text.slice(0, 60_000) }] });

function inside(root: string, path: string): boolean {
  const rest = relative(root, path);
  return rest === "" || rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

function safePath(raw: unknown, roots: string[], write = false): string {
  if (typeof raw !== "string" || !raw || raw.includes("\0")) throw new Error("invalid path");
  const path = resolve(roots[0]!, raw);
  const root = roots.find((candidate) => inside(candidate, path));
  if (!root) throw new Error("path outside authorized workspace");
  if (lstatSync(root).isSymbolicLink()) throw new Error("symbolic links are not allowed");
  let cursor = root;
  for (const part of relative(root, path).split(sep).filter(Boolean)) {
    cursor = join(cursor, part);
    try {
      if (lstatSync(cursor).isSymbolicLink()) throw new Error("symbolic links are not allowed");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (write && !inside(roots[0]!, path)) throw new Error("writes only allowed in working directory");
  return path;
}

function object(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("invalid tool input");
  return raw as Record<string, unknown>;
}

const pathSchema = { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false };

function atomicWrite(target: string, content: string, mode = 0o600): void {
  const tmp = join(dirname(target), `.${basename(target)}.jarvis-${randomUUID()}.tmp`);
  try { writeFileSync(tmp, content, { mode }); renameSync(tmp, target); }
  catch (error) { try { unlinkSync(tmp); } catch { /* best effort */ } throw error; }
}

function mountDirs(path: string, workRoot: string): string[] {
  const dirs: string[] = [];
  let cursor = dirname(path);
  while (inside(workRoot, cursor) && cursor !== workRoot) { dirs.push(cursor); cursor = dirname(cursor); }
  return dirs.reverse().flatMap((dir) => ["--dir", dir]);
}

/** Bubblewrap recipe shared by Docker and the host systemd runner. */
export function codexCommandSandboxArgs(request: AgentRunRequest, command: string, credentialDirs: (string | undefined)[] = [process.env.CODEX_HOME, process.env.ANTIGRAVITY_HOME, process.env.HOME]): string[] {
  const { cwd, readable, forbiddenRoot } = request.dirs;
  const workRoot = dirname(forbiddenRoot);
  const privateDirs = [workRoot, ...credentialDirs, "/codex-home", "/antigravity-home", "/home/jarvis"]
    .filter((path): path is string => typeof path === "string" && isAbsolute(path) && existsSync(path));
  const masked = [...new Set(privateDirs)].flatMap((path) => ["--tmpfs", path]);
  const mounts = [cwd, ...readable].flatMap((path) => [...mountDirs(path, workRoot), path === cwd ? "--bind" : "--ro-bind", path, path]);
  // Claude's runner can install dependencies and consult project services. Keep network parity;
  // isolate filesystem credentials and sibling workspaces rather than disabling that capability.
  return ["--ro-bind", "/", "/", "--tmpfs", "/tmp", ...masked, "--dev", "/dev", "--proc", "/proc", "--unshare-user", "--unshare-pid", "--die-with-parent", ...mounts, "--chdir", cwd, "--", "/bin/sh", "-c", command];
}

/** File and command tools for Codex coding phases; auth/config directories are hidden from commands. */
export function createCodexAgentTools(request: AgentRunRequest): Tool[] {
  const { cwd, readable } = request.dirs;
  const readRoots = [cwd, ...readable];
  const tools: Tool[] = [
    { name: "read_file", description: "Leer un archivo autorizado del repositorio o del contexto de la tarea", inputSchema: pathSchema, async invoke(raw) {
      try { const { path } = object(raw); return reply(true, readFileSync(safePath(path, readRoots), "utf8").slice(0, 60_000)); } catch { return reply(false, "No se pudo leer el archivo autorizado."); }
    } },
    { name: "view_image", description: "Ver una imagen PNG, JPEG o WebP autorizada (sin acceso a otras carpetas)", inputSchema: pathSchema, async invoke(raw) {
      try {
        const { path } = object(raw);
        const safe = safePath(path, readRoots);
        const mime = /\.png$/i.test(safe) ? "image/png" : /\.(?:jpg|jpeg)$/i.test(safe) ? "image/jpeg" : /\.webp$/i.test(safe) ? "image/webp" : undefined;
        if (!mime || !statSync(safe).isFile() || statSync(safe).size > 8 * 1024 * 1024) return reply(false, "Imagen no admitida o demasiado grande.");
        return { success: true, contentItems: [{ type: "inputImage", imageUrl: `data:${mime};base64,${readFileSync(safe).toString("base64")}` }] };
      } catch { return reply(false, "No se pudo ver la imagen autorizada."); }
    } },
    { name: "list_files", description: "Listar entradas de un directorio autorizado", inputSchema: { type: "object", properties: { path: { type: "string" } }, additionalProperties: false }, async invoke(raw) {
      try { const { path } = object(raw); const dir = safePath(path ?? ".", readRoots); return reply(true, readdirSync(dir, { withFileTypes: true }).slice(0, 200).map((entry) => `${entry.isDirectory() ? "d" : "f"} ${entry.name}`).join("\n")); } catch { return reply(false, "No se pudo listar el directorio autorizado."); }
    } },
    { name: "search_text", description: "Buscar texto literal en archivos del repositorio autorizado; no sigue enlaces simbólicos", inputSchema: { type: "object", properties: { query: { type: "string" }, path: { type: "string" } }, required: ["query"], additionalProperties: false }, async invoke(raw) {
      try {
        const { query, path } = object(raw);
        if (typeof query !== "string" || !query.trim() || query.length > 200) throw new Error("invalid query");
        const root = safePath(path ?? ".", readRoots);
        const found: string[] = [];
        let scanned = 0;
        const visit = (target: string) => {
          if (found.length >= 80 || scanned >= 2_000) return;
          const info = lstatSync(target);
          if (info.isSymbolicLink()) return;
          if (info.isDirectory()) {
            for (const entry of readdirSync(target, { withFileTypes: true })) {
              if ([".git", "node_modules", ".next", "dist", "coverage"].includes(entry.name)) continue;
              visit(join(target, entry.name));
            }
            return;
          }
          if (!info.isFile() || info.size > 1_000_000) return;
          scanned++;
          const contents = readFileSync(target, "utf8");
          if (contents.includes("\0")) return;
          for (const [index, line] of contents.split("\n").entries()) {
            if (line.toLowerCase().includes(query.toLowerCase())) found.push(`${relative(cwd, target)}:${index + 1}: ${line.slice(0, 300)}`);
            if (found.length >= 80) break;
          }
        };
        visit(root);
        return reply(true, found.length ? found.join("\n") : "Sin coincidencias en los archivos examinados.");
      } catch { return reply(false, "No se pudo buscar en los archivos autorizados."); }
    } },
    { name: "git_status", description: "Consultar rama y cambios sin confirmar del repositorio de trabajo", inputSchema: { type: "object", properties: {}, additionalProperties: false }, async invoke() {
      try { const { stdout } = await exec("git", ["-c", "safe.directory=*", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "status", "--short", "--branch"], { cwd, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: "/tmp", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" }, timeout: 10_000, maxBuffer: 60_000 }); return reply(true, stdout); }
      catch { return reply(false, "No se pudo consultar Git."); }
    } },
  ];
  if (request.role === "executor") {
    tools.push({ name: "write_file", description: "Crear o reemplazar un archivo dentro del repositorio de trabajo", inputSchema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"], additionalProperties: false }, async invoke(raw) {
      try {
        const { path, content } = object(raw);
        if (typeof content !== "string" || content.length > 1_000_000) throw new Error("invalid content");
        const target = safePath(path, [cwd], true);
        mkdirSync(dirname(target), { recursive: true });
        safePath(path, [cwd], true);
        let mode = 0o600;
        try { mode = statSync(target).mode & 0o777; } catch { /* new file */ }
        atomicWrite(target, content, mode);
        return reply(true, `Archivo escrito: ${relative(cwd, target)}`);
      } catch { return reply(false, "No se pudo escribir el archivo autorizado."); }
    } });
    tools.push({ name: "edit_file", description: "Reemplazar exactamente una ocurrencia de texto en un archivo del repositorio; rechaza cambios ambiguos o concurrentes", inputSchema: { type: "object", properties: { path: { type: "string" }, oldText: { type: "string" }, newText: { type: "string" } }, required: ["path", "oldText", "newText"], additionalProperties: false }, async invoke(raw) {
      let authorized = false;
      try {
        const { path, oldText, newText } = object(raw);
        if (typeof oldText !== "string" || !oldText || typeof newText !== "string" || oldText.length > 1_000_000 || newText.length > 1_000_000) throw new Error("invalid edit");
        const target = safePath(path, [cwd], true);
        authorized = true;
        if (statSync(target).size > 1_000_000) throw new Error("file too large");
        const original = readFileSync(target, "utf8");
        const first = original.indexOf(oldText);
        if (first < 0 || original.indexOf(oldText, first + oldText.length) >= 0) {
          return { ...reply(false, "No se pudo editar: el texto no aparece una sola vez en el archivo."), recoverable: true };
        }
        safePath(path, [cwd], true);
        if (readFileSync(target, "utf8") !== original) {
          return { ...reply(false, "No se pudo editar: el archivo cambió mientras se leía."), recoverable: true };
        }
        atomicWrite(target, `${original.slice(0, first)}${newText}${original.slice(first + oldText.length)}`, statSync(target).mode & 0o777);
        return reply(true, `Archivo editado: ${relative(cwd, target)}`);
      } catch {
        return { ...reply(false, "No se pudo editar: el texto no aparece una sola vez o el archivo no está autorizado."), ...(authorized ? { recoverable: true } : {}) };
      }
    } });
  }
  if (request.role === "executor" || request.role === "reviewer") {
    tools.push({ name: "run_command", description: "Ejecutar pruebas, instalar dependencias o comandos del repositorio dentro de Bubblewrap, sin acceso a credenciales ni otros trabajos", inputSchema: { type: "object", properties: { command: { type: "string" }, timeoutMs: { type: "integer", minimum: 1000, maximum: 300000 } }, required: ["command"], additionalProperties: false }, async invoke(raw) {
      let command: string;
      let timeoutMs: number;
      try {
        const parsed = object(raw);
        if (typeof parsed.command !== "string" || !parsed.command.trim()) {
          return { ...reply(false, "Comando vacío o inválido."), recoverable: true };
        }
        if (parsed.command.length > 16_000) {
          return { ...reply(false, "Comando demasiado largo (máximo 16000 caracteres): guardalo en un archivo temporal o dividilo."), recoverable: true };
        }
        command = parsed.command;
        timeoutMs = typeof parsed.timeoutMs === "number" ? parsed.timeoutMs : 60_000;
      } catch {
        return { ...reply(false, "Parámetros de comando inválidos."), recoverable: true };
      }
      try {
        const { stdout, stderr } = await exec("bwrap", codexCommandSandboxArgs(request, command), { cwd, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: "/tmp", LANG: "C.UTF-8", CI: "true" }, timeout: timeoutMs, maxBuffer: 2_000_000 });
        return { ...reply(true, `${stdout}\n${stderr}`), exitCode: 0 };
      } catch (error) {
        const detail = error as { stdout?: string; stderr?: string; code?: number; killed?: boolean; signal?: string };
        // A nonzero exit or command timeout is an ordinary test/build result the agent can fix and rerun;
        // only a sandbox/startup failure means the tool itself was unavailable.
        if (detail.killed && detail.signal) {
          return { ...reply(true, `Comando superó el tiempo máximo (${detail.signal}); podés reintentarlo con un timeoutMs mayor: ${String(detail.stdout ?? "").slice(0, 20_000)}\n${String(detail.stderr ?? "").slice(0, 20_000)}`), exitCode: 124 };
        }
        return { ...reply(typeof detail.code === "number", `Comando falló${typeof detail.code === "number" ? ` (exit ${detail.code})` : " (sandbox no disponible)"}: ${String(detail.stdout ?? "").slice(0, 20_000)}\n${String(detail.stderr ?? "").slice(0, 20_000)}`), ...(typeof detail.code === "number" ? { exitCode: detail.code } : {}) };
      }
    } });
  }
  return tools;
}
