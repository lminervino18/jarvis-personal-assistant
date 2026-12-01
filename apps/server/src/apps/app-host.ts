import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Exec } from "../publisher/publisher.js";
import { AppRequest, type AppResult, verifyAppRequest } from "./app-spool.js";

const STEP_TIMEOUT_MS = 10 * 60_000;
const HEALTH_ATTEMPTS = 20;
const HEALTH_INTERVAL_MS = 2_000;
const LOG_LINES = "25";

export interface AppHostConfig {
  /** The spool shared with the server: requests, results, done and archive. */
  spoolDir: string;
  /** Where running apps keep their code and data. */
  runtimeDir: string;
  signingKey: string;
  image: string;
  network: string;
  memory: string;
  cpus: string;
  /** The user the containers run as: the owner of the app folders. */
  user: string;
}

const HEALTH_SCRIPT = "fetch('http://127.0.0.1:'+process.env.PORT+process.env.BASE_PATH+'/').then(r=>process.exit(r.status<500?0:1),()=>process.exit(1))";

/**
 * The only piece that touches Docker for apps. It runs on the host as the deploy user and acts
 * only on requests signed by the server: a deploy unpacks the code and starts the app's
 * container on the apps network; a stop archives code and data, then removes everything; a
 * delete removes everything and the app's archives without keeping anything.
 */
export class AppHost {
  private readonly requestsDir: string;
  private readonly resultsDir: string;
  private readonly doneDir: string;
  private readonly archiveDir: string;

  constructor(
    private readonly config: AppHostConfig,
    private readonly exec: Exec,
    private readonly log: { info(data: object, message: string): void; warn(data: object, message: string): void },
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    this.requestsDir = join(config.spoolDir, "requests");
    this.resultsDir = join(config.spoolDir, "results");
    this.doneDir = join(config.spoolDir, "done");
    this.archiveDir = join(config.spoolDir, "archive");
  }

  /** Handles every waiting request in the order they arrived, so a take-down never runs before an earlier deploy. */
  async runPending(): Promise<void> {
    for (;;) {
      const names = existsSync(this.requestsDir) ? readdirSync(this.requestsDir).filter((name) => name.endsWith(".json") && !name.startsWith(".")) : [];
      if (names.length === 0) return;
      const arrival = new Map(names.map((name) => [name, statSync(join(this.requestsDir, name)).mtimeMs]));
      names.sort((a, b) => arrival.get(a)! - arrival.get(b)! || a.localeCompare(b));
      for (const name of names) await this.handle(name.slice(0, -5));
    }
  }

  private async handle(id: string): Promise<void> {
    let request: AppRequest | undefined;
    try {
      const parsed = AppRequest.safeParse(JSON.parse(readFileSync(join(this.requestsDir, `${id}.json`), "utf8")));
      if (parsed.success && parsed.data.id === id && verifyAppRequest(this.config.signingKey, parsed.data)) request = parsed.data;
    } catch {
      request = undefined;
    }
    if (!request) {
      this.log.warn({ id }, "app request refused: unreadable or not signed");
      this.finish(id);
      return;
    }
    const result = request.kind === "deploy" ? await this.deploy(request) : await this.stop(request, request.kind === "delete");
    this.write(result);
    this.finish(id);
    this.log.info({ app: request.appId, kind: request.kind, status: result.status }, "app request handled");
  }

  private async deploy(request: AppRequest): Promise<AppResult> {
    const fail = (message: string): AppResult => ({ id: request.id, status: "failed", message: message.slice(0, 600), at: new Date().toISOString() });
    const tarball = join(this.requestsDir, `${request.id}.tar.gz`);
    if (!existsSync(tarball) || !request.tarSha256 || (await sha256File(tarball)) !== request.tarSha256) return fail("el paquete de la app no coincide con el pedido firmado");
    const folder = this.folder(request);
    const fresh = join(folder, "app.new");
    rmSync(fresh, { recursive: true, force: true });
    mkdirSync(fresh, { recursive: true });
    mkdirSync(join(folder, "data"), { recursive: true });
    const unpacked = await this.run("tar", ["-xzf", tarball, "-C", fresh, "--no-same-owner"], folder);
    if (unpacked.code !== 0) return fail(`no pude desempaquetarla: ${unpacked.output.slice(-300)}`);
    if (!existsSync(join(fresh, "server.mjs"))) return fail("el paquete no tiene server.mjs");
    const name = containerName(request);
    await this.run("docker", ["rm", "-f", name], folder);
    rmSync(join(folder, "app.old"), { recursive: true, force: true });
    if (existsSync(join(folder, "app"))) renameSync(join(folder, "app"), join(folder, "app.old"));
    renameSync(fresh, join(folder, "app"));
    rmSync(join(folder, "app.old"), { recursive: true, force: true });
    await this.ensureNetwork(folder);
    const started = await this.run("docker", this.runArgs(request, folder), folder);
    if (started.code !== 0) return fail(`docker no la pudo arrancar: ${started.output.slice(-300)}`);
    for (let attempt = 0; attempt < HEALTH_ATTEMPTS; attempt++) {
      await this.sleep(HEALTH_INTERVAL_MS);
      const health = await this.run("docker", ["exec", name, "node", "-e", HEALTH_SCRIPT], folder);
      if (health.code === 0) return { id: request.id, status: "live", at: new Date().toISOString() };
      const state = await this.run("docker", ["inspect", "-f", "{{.State.Running}}", name], folder);
      if (state.output.trim() !== "true") break;
    }
    const logs = await this.run("docker", ["logs", "--tail", LOG_LINES, name], folder);
    await this.run("docker", ["rm", "-f", name], folder);
    return fail(`arrancó pero no respondió en ${(HEALTH_ATTEMPTS * HEALTH_INTERVAL_MS) / 1000} s. Últimas líneas: ${logs.output.slice(-450)}`);
  }

  private async stop(request: AppRequest, purge: boolean): Promise<AppResult> {
    const folder = this.folder(request);
    await this.run("docker", ["rm", "-f", containerName(request)], this.config.runtimeDir);
    let archive: string | undefined;
    const parts = purge ? [] : ["app", "data"].filter((part) => existsSync(join(folder, part)));
    if (purge) this.removeArchives(request.appId);
    if (parts.length > 0) {
      mkdirSync(this.archiveDir, { recursive: true });
      archive = `app-${request.appId}-${new Date().toISOString().slice(0, 10)}-${request.id.slice(0, 8)}.tar.gz`;
      const packed = await this.run("tar", ["-czf", join(this.archiveDir, archive), "--exclude=app/node_modules", "-C", folder, ...parts], folder);
      if (packed.code !== 0) return { id: request.id, status: "failed", message: `no pude archivarla: ${packed.output.slice(-300)}`, at: new Date().toISOString() };
    }
    rmSync(folder, { recursive: true, force: true });
    return { id: request.id, status: "stopped", ...(archive ? { archive } : {}), at: new Date().toISOString() };
  }

  private removeArchives(appId: number): void {
    if (!existsSync(this.archiveDir)) return;
    for (const name of readdirSync(this.archiveDir)) if (name.startsWith(`app-${appId}-`)) rmSync(join(this.archiveDir, name), { force: true });
  }

  private runArgs(request: AppRequest, folder: string): string[] {
    const name = containerName(request);
    const { image, network, memory, cpus, user } = this.config;
    return [
      "run", "-d", "--name", name, "--network", network, "--network-alias", name,
      "--user", user, "--read-only", "--tmpfs", "/tmp:size=64m", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "--memory", memory, "--cpus", cpus, "--pids-limit", "128", "--restart", "unless-stopped", "--label", `jarvis.app=${request.appId}`,
      "-v", `${join(folder, "app")}:/app:ro`, "-v", `${join(folder, "data")}:/data`,
      "-e", "PORT=8080", "-e", `BASE_PATH=/a/${request.secret}`, "-e", "DATA_DIR=/data", "-e", "HOME=/tmp", "-e", "NODE_ENV=production",
      "-w", "/app", image, "node", "server.mjs",
    ];
  }

  private async ensureNetwork(cwd: string): Promise<void> {
    const found = await this.run("docker", ["network", "inspect", this.config.network], cwd);
    if (found.code !== 0) await this.run("docker", ["network", "create", this.config.network], cwd);
  }

  private folder(request: AppRequest): string {
    return join(this.config.runtimeDir, String(request.appId));
  }

  private run(command: string, args: string[], cwd: string) {
    mkdirSync(cwd, { recursive: true });
    return this.exec(command, args, { cwd, timeoutMs: STEP_TIMEOUT_MS });
  }

  private write(result: AppResult): void {
    mkdirSync(this.resultsDir, { recursive: true });
    const pending = join(this.resultsDir, `.${result.id}.json`);
    writeFileSync(pending, JSON.stringify(result), { mode: 0o640 });
    renameSync(pending, join(this.resultsDir, `${result.id}.json`));
  }

  private finish(id: string): void {
    mkdirSync(this.doneDir, { recursive: true });
    for (const ext of [".json", ".tar.gz"]) {
      const from = join(this.requestsDir, `${id}${ext}`);
      if (!existsSync(from)) continue;
      if (ext === ".tar.gz") rmSync(from, { force: true });
      else renameSync(from, join(this.doneDir, `${id}${ext}`));
    }
  }
}

export function containerName(request: Pick<AppRequest, "secret">): string {
  return `app-${request.secret}`;
}

function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")))
      .on("error", reject);
  });
}
