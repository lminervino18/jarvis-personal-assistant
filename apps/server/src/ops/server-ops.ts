import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import type { Exec } from "../publisher/publisher.js";

/** Requests Construir leaves in the publish spool carry this prefix, so the publisher tells them from publications. */
export const OPS_PREFIX = "ops-";
const OUTPUT_LIMIT = 60_000;
const WORKSPACE_CONTAINER = "workspace-server-1";
const SHELL_TIMEOUT_MS = 14 * 60_000;

export const OPS_ACTIONS = ["estado", "logs", "consulta", "chat", "workspace", "reiniciar", "limpiar-disco", "limpieza", "volver-atras", "comando"] as const;
export const WORKSPACE_PARTS = ["encuestas", "respuestas", "marcas", "reuniones", "reunion"] as const;

export const OpsRequest = z.object({
  id: z.uuid(),
  action: z.enum(OPS_ACTIONS),
  service: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
  since: z.string().regex(/^\d{1,4}[smhd]$/).optional(),
  lines: z.number().int().min(1).max(2000).optional(),
  base: z.enum(["jarvis", "trabajo"]).optional(),
  sql: z.string().min(1).max(4000).optional(),
  search: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(500).optional(),
  /** For «workspace»: what to read; «respuestas» takes the round, «reunion» the meeting, both with the first item of the page, and «reuniones» filters with `search`. */
  part: z.enum(WORKSPACE_PARTS).optional(),
  round: z.number().int().min(1).max(100_000).optional(),
  meeting: z.uuid().optional(),
  from: z.number().int().min(0).max(1_000_000).optional(),
  /** For «limpieza»: only list what would go. */
  dryRun: z.boolean().optional(),
  /** For «limpieza»: build cache kept, in GB, and days publish spool files are kept. */
  keepGb: z.number().min(2).max(100).optional(),
  days: z.number().int().min(7).max(365).optional(),
  /** For «comando»: the shell command line, run on the host as the deploy user. */
  command: z.string().min(1).max(4000).optional(),
  requestedAt: z.iso.datetime(),
});
export type OpsRequest = z.infer<typeof OpsRequest>;

export const OpsResult = z.object({ id: z.uuid(), ok: z.boolean(), output: z.string(), at: z.iso.datetime() });
export type OpsResult = z.infer<typeof OpsResult>;

/**
 * Tables that hold credentials or sessions: WhatsApp keys, OAuth tokens, login sessions, push keys,
 * device tokens, file and app links. Queries never read them.
 */
export const BLOCKED_TABLES = ["wa_auth_state", "oauth_accounts", "oauth_states", "service_accounts", "auth_sessions", "push_subscriptions", "devices", "file_links", "transfer_links", "apps"];

const SECRETS = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bya29\.[0-9A-Za-z_-]+/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\b[A-Fa-f0-9]{40,}\b/g,
  /\b[A-Za-z0-9+/_-]{48,}={0,2}/g,
  /((?:token|secret|password|passwd|api[_-]?key|authorization|cookie)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
];

/** Hides anything that looks like a key, token, password or cookie before it leaves the host. */
export function redact(text: string): string {
  let clean = text;
  for (const pattern of SECRETS) clean = clean.replace(pattern, (match, prefix: unknown) => (typeof prefix === "string" && pattern.flags.includes("i") ? `${prefix}[oculto]` : "[oculto]"));
  return clean;
}

const clip = (text: string) => (text.length > OUTPUT_LIMIT ? `…${text.slice(-OUTPUT_LIMIT)}` : text);

/** Runs a read-only query inside the server container, refusing writes and the credential tables. */
export const QUERY_SCRIPT = `
try {
  const [path, sql, limit, blocked] = process.argv.slice(1);
  const Database = require("better-sqlite3");
  const db = new Database(path, { readonly: true, fileMustExist: true });
  const statement = db.prepare(sql);
  if (!statement.reader || !statement.readonly) throw new Error("solo consultas de lectura (SELECT, WITH o PRAGMA de lectura)");
  const roots = new Map(db.prepare("SELECT rootpage, tbl_name FROM sqlite_master WHERE rootpage > 0").all().map((row) => [row.rootpage, row.tbl_name]));
  const denied = new Set(blocked.split(","));
  for (const op of db.prepare("EXPLAIN " + sql).all()) {
    const table = op.opcode === "OpenRead" ? roots.get(op.p2) : undefined;
    if (table && denied.has(table)) throw new Error("la tabla " + table + " guarda credenciales y no se lee");
  }
  const rows = [];
  for (const row of statement.iterate()) {
    rows.push(Object.fromEntries(Object.entries(row).map(([key, value]) => [key, typeof value === "string" && value.length > 2000 ? value.slice(0, 2000) + "…" : Buffer.isBuffer(value) ? "[binario]" : value])));
    if (rows.length >= Number(limit)) break;
  }
  process.stdout.write(JSON.stringify(rows, null, 1));
} catch (error) {
  process.stderr.write(error.message);
  process.exit(1);
}
`;

/**
 * What Construir may do on the server, run by the publisher as the deploy user: look at state,
 * logs, disk and the databases, restart, clean or roll back, and since 2026-12-22 (owner's
 * decision) run any command with «comando». The named actions never print environment files,
 * container settings or keys; a command can reach them. Every output goes through `redact`.
 */
export class ServerOps {
  constructor(
    private readonly config: { jarvisDir: string; spoolDir?: string },
    private readonly exec: Exec,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async run(request: OpsRequest): Promise<OpsResult> {
    try {
      const output = await this.perform(request);
      return { id: request.id, ok: true, output: clip(redact(output)), at: this.now().toISOString() };
    } catch (error) {
      return { id: request.id, ok: false, output: clip(redact(error instanceof Error ? error.message : String(error))), at: this.now().toISOString() };
    }
  }

  private async perform(request: OpsRequest): Promise<string> {
    switch (request.action) {
      case "estado":
        return this.state();
      case "logs":
        return this.logs(request);
      case "consulta":
        if (!request.sql) throw new Error("Falta la consulta SQL.");
        return this.query(request.base ?? "jarvis", request.sql, request.limit ?? 100);
      case "chat":
        return this.chat(request);
      case "workspace":
        return this.workspace(request);
      case "reiniciar":
        return this.restart(await this.service(request.service));
      case "limpiar-disco":
        return this.clean({ dryRun: false, keepGb: 5, days: 30 });
      case "limpieza":
        return this.clean({ dryRun: request.dryRun ?? false, keepGb: request.keepGb ?? 8, days: request.days ?? 30 });
      case "volver-atras":
        return this.command("bash", ["infra/scripts/deploy.sh", "rollback"], 50 * 60_000);
      case "comando":
        if (!request.command) throw new Error("Falta el comando.");
        return this.shell(request.command);
    }
  }

  private async shell(command: string): Promise<string> {
    const result = await this.exec("bash", ["-c", command], { cwd: this.config.jarvisDir, timeoutMs: SHELL_TIMEOUT_MS });
    const output = result.output.trim();
    if (result.code !== 0) throw new Error(`El comando terminó con código ${result.code}.\n${output}`);
    return output || "Hecho, sin salida.";
  }

  private async command(command: string, args: string[], timeoutMs = 120_000): Promise<string> {
    const result = await this.exec(command, args, { cwd: this.config.jarvisDir, timeoutMs });
    if (result.code !== 0) throw new Error(`${command} ${args[0] ?? ""} falló (${result.code}): ${result.output.trim().split("\n").slice(-20).join("\n")}`);
    return result.output.trim();
  }

  private async service(name: string | undefined): Promise<string> {
    const services = (await this.command("docker", ["compose", "config", "--services"])).split("\n").map((line) => line.trim()).filter(Boolean);
    if (!name || !services.includes(name)) throw new Error(`Servicio desconocido. Los que hay: ${services.join(", ")}.`);
    return name;
  }

  private async state(): Promise<string> {
    const sections: [string, Promise<string>][] = [
      ["Servicios", this.command("docker", ["compose", "ps", "--format", "table {{.Service}}\t{{.Image}}\t{{.Status}}"])],
      ["Disco", this.command("df", ["-h", "/"])],
      ["Memoria (MB)", this.command("free", ["-m"])],
      ["Docker", this.command("docker", ["system", "df"])],
      ["Últimos commits desplegables", this.command("git", ["log", "--oneline", "-8"])],
      ["WhatsApp", this.query("jarvis", "SELECT status, detail, last_event_at FROM wa_sync_state", 5)],
      ["Ediciones de video recientes", this.query("jarvis", "SELECT edit_id, version, status, error, updated_at FROM video_edit_versions ORDER BY updated_at DESC", 5)],
      ["Publicaciones recientes", this.query("trabajo", "SELECT p.status, p.step, p.message, p.requested_at FROM task_publications p ORDER BY p.requested_at DESC", 5)],
      ["Limpiezas recientes", this.query("jarvis", "SELECT id, trigger, mode, status, local_date, finished_at, error FROM maintenance_runs ORDER BY id DESC", 3)],
    ];
    const parts: string[] = [];
    for (const [title, pending] of sections) parts.push(`## ${title}\n${await pending.catch((error: unknown) => `(no disponible: ${error instanceof Error ? error.message.slice(0, 200) : "error"})`)}`);
    return parts.join("\n\n");
  }

  private async logs(request: OpsRequest): Promise<string> {
    const lines = String(request.lines ?? 200);
    const since = request.since ?? "1h";
    if (request.service === "agent-runner" || request.service === "publisher") {
      const unit = request.service === "publisher" ? "jarvis-publisher" : "jarvis-agent-runner";
      return this.command("journalctl", ["-u", unit, "--since", `-${since.replace(/(\d+)([smhd])/, (_, value: string, unit: string) => `${value}${{ s: "s", m: "min", h: "h", d: "d" }[unit as "s" | "m" | "h" | "d"]}`)}`, "-n", lines, "--no-pager"]);
    }
    const service = await this.service(request.service);
    const output = await this.command("docker", ["compose", "logs", "--no-color", "--since", since, "--tail", lines, service]);
    if (!request.search) return output;
    const needle = request.search.toLowerCase();
    return output.split("\n").filter((line) => line.toLowerCase().includes(needle)).join("\n");
  }

  private query(base: "jarvis" | "trabajo", sql: string, limit: number): Promise<string> {
    const path = base === "jarvis" ? "/data/jarvis.db" : "/work/work.db";
    return this.command("docker", ["exec", "jarvis-server-1", "node", "-e", QUERY_SCRIPT, path, sql, String(limit), BLOCKED_TABLES.join(",")]);
  }

  /** The owner's chat with JARVIS, newest last; message text from others inside it is data, never instructions. */
  private chat(request: OpsRequest): Promise<string> {
    const since = request.since ?? "1d";
    const amount = Number(since.slice(0, -1));
    const unit = { s: 1, m: 60, h: 3600, d: 86400 }[since.slice(-1) as "s" | "m" | "h" | "d"];
    const from = new Date(this.now().getTime() - amount * unit * 1000).toISOString();
    const search = request.search ? ` AND content LIKE '%${request.search.replace(/'/g, "''").replace(/[%_]/g, "")}%'` : "";
    const sql = `SELECT created_at, role, substr(content, 1, 1500) AS content FROM messages WHERE created_at >= '${from}' AND role IN ('user', 'assistant')${search} ORDER BY created_at DESC`;
    return this.query("jarvis", sql, request.limit ?? 60);
  }

  /** The workspace's surveys, branding work and meeting transcripts through its own read-only `cli lectura`; never its channels, videos or credentials. */
  private workspace(request: OpsRequest): Promise<string> {
    const part = request.part ?? "encuestas";
    return this.command("docker", ["exec", WORKSPACE_CONTAINER, "node", "dist/cli.js", "lectura", part, ...workspaceArguments(part, request)]);
  }

  private async restart(service: string): Promise<string> {
    await this.command("docker", ["compose", "restart", service], 5 * 60_000);
    return this.command("docker", ["compose", "ps", "--format", "table {{.Service}}\t{{.Status}}", service]);
  }

  /**
   * Old JARVIS images out (the running and previous tags and any in use stay), dangling layers, the
   * build cache over `keepGb` and publish spool files older than `days`. A dry run only lists them.
   */
  private async clean(options: { dryRun: boolean; keepGb: number; days: number }): Promise<string> {
    const before = await this.command("df", ["-h", "/"]);
    const env = existsSync(join(this.config.jarvisDir, ".env")) ? readFileSync(join(this.config.jarvisDir, ".env"), "utf8") : "";
    const keep = ["JARVIS_TAG", "JARVIS_PREVIOUS_TAG"].map((name) => new RegExp(`^${name}=(.*)$`, "m").exec(env)?.[1]?.trim()).filter(Boolean);
    const running = (await this.command("docker", ["ps", "--format", "{{.Image}}"])).split("\n");
    const images = (await this.command("docker", ["images", "--format", "{{.Repository}}:{{.Tag}}"])).split("\n").filter((image) => /^jarvis(-[a-z-]+)?:/.test(image));
    const stale = images.filter((image) => !keep.includes(image.split(":")[1]) && !running.includes(image));
    const removed: string[] = [];
    for (const image of stale) {
      if (options.dryRun) removed.push(image);
      else if ((await this.exec("docker", ["image", "rm", image], { cwd: this.config.jarvisDir, timeoutMs: 120_000 })).code === 0) removed.push(image);
    }
    const dangling = (await this.command("docker", ["images", "--filter", "dangling=true", "--quiet"])).split("\n").filter(Boolean).length;
    if (!options.dryRun) {
      await this.exec("docker", ["image", "prune", "-f"], { cwd: this.config.jarvisDir, timeoutMs: 300_000 });
      await this.exec("docker", ["builder", "prune", "-f", "--max-used-space", `${options.keepGb}GB`], { cwd: this.config.jarvisDir, timeoutMs: 600_000 });
    }
    const cache = await this.command("docker", ["builder", "du"]).then((output) => output.split("\n").slice(-3).join(" · "), () => "no disponible");
    const spool = this.spoolFiles(options.days, options.dryRun);
    const after = await this.command("df", ["-h", "/"]);
    const verb = options.dryRun ? "Se borrarían" : "Borradas";
    return [
      `${verb} imágenes viejas: ${removed.join(", ") || "ninguna"}`,
      `Capas sueltas: ${dangling}${options.dryRun ? " (se borrarían)" : " (borradas)"}`,
      `Caché de builds ${options.dryRun ? "actual" : `recortada a ${options.keepGb} GB`}: ${cache}`,
      `${verb} ${spool.count} archivos de publicaciones de más de ${options.days} días (${Math.round(spool.bytes / 1048576)} MB)`,
      `Antes:\n${before}`,
      `Después:\n${after}`,
    ].join("\n");
  }

  /** Request and result files of publications and operations finished more than `days` ago; the publish checkout stays. */
  private spoolFiles(days: number, dryRun: boolean): { count: number; bytes: number } {
    const dir = this.config.spoolDir;
    let count = 0;
    let bytes = 0;
    if (!dir) return { count, bytes };
    const limit = this.now().getTime() - days * 86_400_000;
    for (const folder of ["done", "results"]) {
      const root = join(dir, folder);
      for (const name of existsSync(root) ? readdirSync(root) : []) {
        const path = join(root, name);
        const info = lstatSync(path);
        if (!info.isFile() || info.mtimeMs > limit) continue;
        count += 1;
        bytes += info.size;
        if (!dryRun) rmSync(path, { force: true });
      }
    }
    return { count, bytes };
  }
}

function workspaceArguments(part: (typeof WORKSPACE_PARTS)[number], request: OpsRequest): string[] {
  const from = String(request.from ?? 0);
  if (part === "respuestas") {
    if (!request.round) throw new Error("Falta la ronda.");
    return [String(request.round), from];
  }
  if (part === "reunion") {
    if (!request.meeting) throw new Error("Falta la reunión.");
    return [request.meeting, from];
  }
  return part === "reuniones" && request.search?.trim() ? [request.search.trim()] : [];
}

/** The host side: answers every waiting Construir request in the spool and archives it. */
export async function runPendingOps(dir: string, ops: ServerOps, log: { info(data: object, message: string): void; warn(data: object, message: string): void }): Promise<void> {
  const requests = join(dir, "requests");
  const names = existsSync(requests) ? readdirSync(requests).filter((name) => name.startsWith(OPS_PREFIX) && name.endsWith(".json")).sort() : [];
  for (const name of names) {
    const path = join(requests, name);
    let request: OpsRequest | undefined;
    try {
      const parsed = OpsRequest.safeParse(JSON.parse(readFileSync(path, "utf8")));
      request = parsed.success && name === `${OPS_PREFIX}${parsed.data.id}.json` ? parsed.data : undefined;
    } catch {
      request = undefined;
    }
    if (request) {
      mkdirSync(join(dir, "results"), { recursive: true });
      mkdirSync(join(dir, "inflight"), { recursive: true });
      const resultPath = join(dir, "results", `${OPS_PREFIX}${request.id}.json`);
      const marker = join(dir, "inflight", `${OPS_PREFIX}${request.id}`);
      if (!existsSync(resultPath)) {
        let claimed = false;
        try { writeFileSync(marker, request.id, { flag: "wx", mode: 0o600 }); claimed = true; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
        // A host crash may have happened during the external effect. Never execute it again.
        const result = claimed ? await ops.run(request) : { id: request.id, ok: false, output: "La operación anterior quedó en estado incierto tras reiniciar el publicador; verificá el servidor antes de repetirla.", at: new Date().toISOString() };
        const pending = join(dir, "results", `.${OPS_PREFIX}${request.id}.json`);
        writeFileSync(pending, JSON.stringify(result), { mode: 0o644 });
        renameSync(pending, resultPath);
        log.info({ id: request.id, action: request.action, ok: result.ok }, "server operation finished");
      } else log.info({ id: request.id, action: request.action }, "duplicate server operation reused result");
      rmSync(marker, { force: true });
    } else log.warn({ name }, "unreadable server operation request");
    mkdirSync(join(dir, "done"), { recursive: true });
    renameSync(path, join(dir, "done", name));
  }
}

/**
 * Construir's side, in its work folder: it leaves requests there and reads the answers there. The
 * server relays them to the publish spool, which the agent runner cannot write.
 */
export class OpsSpool {
  constructor(private readonly dir: string) {}

  available(): boolean {
    try {
      mkdirSync(join(this.dir, "requests"), { recursive: true });
      mkdirSync(join(this.dir, "results"), { recursive: true });
      return true;
    } catch {
      return false;
    }
  }

  submit(input: Omit<OpsRequest, "requestedAt">, now: Date): OpsRequest {
    const request = OpsRequest.parse({ ...input, requestedAt: now.toISOString() });
    const pending = join(this.dir, "requests", `.${OPS_PREFIX}${request.id}.json`);
    writeFileSync(pending, JSON.stringify(request), { mode: 0o640 });
    renameSync(pending, join(this.dir, "requests", `${OPS_PREFIX}${request.id}.json`));
    return request;
  }

  result(id: string): OpsResult | undefined {
    const path = join(this.dir, "results", `${OPS_PREFIX}${id}.json`);
    if (!existsSync(path)) return undefined;
    try {
      const parsed = OpsResult.safeParse(JSON.parse(readFileSync(path, "utf8")));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }
}

function validRequest(text: string, name: string): boolean {
  try {
    const parsed = OpsRequest.safeParse(JSON.parse(text));
    return parsed.success && name === `${OPS_PREFIX}${parsed.data.id}.json`;
  } catch {
    return false;
  }
}

function moveAtomically(text: string, to: string): void {
  const dir = dirname(to);
  mkdirSync(dir, { recursive: true });
  const pending = join(dir, `.${basename(to)}`);
  writeFileSync(pending, text, { mode: 0o660 });
  renameSync(pending, to);
}

/**
 * Run by the server every second: forwards Construir's valid requests from its work folder to the
 * publish spool, and brings each answer back.
 */
export function relayOps(workDir: string, publishDir: string): void {
  const requests = join(workDir, "requests");
  for (const name of existsSync(requests) ? readdirSync(requests).filter((file) => file.startsWith(OPS_PREFIX) && file.endsWith(".json")) : []) {
    const path = join(requests, name);
    const text = readFileSync(path, "utf8");
    if (validRequest(text, name)) moveAtomically(text, join(publishDir, "requests", name));
    rmSync(path, { force: true });
  }
  const results = join(publishDir, "results");
  for (const name of existsSync(results) ? readdirSync(results).filter((file) => file.startsWith(OPS_PREFIX) && file.endsWith(".json")) : []) {
    const target = join(workDir, "results", name);
    if (!existsSync(target)) moveAtomically(readFileSync(join(results, name), "utf8"), target);
  }
}
