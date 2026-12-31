import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { BrowserContext, Page } from "playwright-core";
import { openBrowser, proxyFromEnvironment } from "./launch.js";
import { LOGIN_PATH, LoginStore } from "./login-store.js";

const TEXT_LIMIT = 60_000;
const WAIT_STEP_MS = 3000;

const USAGE = `jbrowse: el navegador real de los agentes (Chrome, con las sesiones que el dueño dejó abiertas)
  jbrowse text <url> [--scroll=N] [--wait=MS]      texto visible, título y links de la página, ya renderizada
  jbrowse shot <url> <archivo.png> [--full]        captura de pantalla (la podés abrir con Read para ver un captcha o un botón)
  jbrowse html <url> <archivo.html>                el HTML ya renderizado
  jbrowse run <script.mjs> [url]                   corre tu script: export default async ({ page, context }) => { ... }; lo que devuelva se imprime
  jbrowse login <url> --site=NOMBRE --reason=TEXTO le manda un link al dueño para que se loguee en ese sitio; no espera
  jbrowse login-status <id>                        pending | open | done | cancelled | expired
  jbrowse login-wait <id> [--minutes=8]            espera a que el dueño termine; después podés seguir
Las cookies de lo que hagas se guardan solas para las próximas búsquedas.`;

function flags(args: string[]): { positional: string[]; named: Map<string, string> } {
  const named = new Map<string, string>();
  const positional: string[] = [];
  for (const arg of args) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (match) named.set(match[1] as string, match[2] ?? "true");
    else positional.push(arg);
  }
  return { positional, named };
}

async function settle(page: Page, scrolls: number, waitMs: number): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: 12_000 }).catch(() => undefined);
  for (let step = 0; step < scrolls; step += 1) {
    await page.mouse.wheel(0, 1600);
    await page.waitForTimeout(700);
  }
  if (waitMs > 0) await page.waitForTimeout(waitMs);
}

async function withBrowser<T>(statePath: string, action: (page: Page, context: BrowserContext) => Promise<T>): Promise<T> {
  const proxy = proxyFromEnvironment();
  const open = await openBrowser({ statePath, ...(proxy ? { proxy } : {}) });
  try {
    return await action(await open.context.newPage(), open.context);
  } finally {
    await open.close();
  }
}

async function readPage(page: Page, url: string, scrolls: number, waitMs: number) {
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await settle(page, scrolls, waitMs);
  const data = (await page.evaluate(`({
    title: document.title,
    text: document.body ? document.body.innerText : "",
    links: [...document.querySelectorAll("a[href]")].slice(0, 400).map((anchor) => ({ text: (anchor.textContent || "").trim().slice(0, 120), href: anchor.href })),
  })`)) as { title: string; text: string; links: { text: string; href: string }[] };
  return { url: page.url(), status: response?.status() ?? null, title: data.title, text: data.text.slice(0, TEXT_LIMIT), truncated: data.text.length > TEXT_LIMIT, links: data.links };
}

function writeOut(path: string, content: string | Buffer): void {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, content);
}

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const [command, ...rest] = argv;
  const { positional, named } = flags(rest);
  const store = new LoginStore(env.JARVIS_BROWSER_DIR ?? "/work/browser");
  const print = (value: unknown) => process.stdout.write(`${typeof value === "string" ? value : JSON.stringify(value)}\n`);
  if (command === "text" && positional[0]) {
    print(await withBrowser(store.statePath, (page) => readPage(page, positional[0] as string, Number(named.get("scroll") ?? 0), Number(named.get("wait") ?? 0))));
    return 0;
  }
  if (command === "shot" && positional[0] && positional[1]) {
    await withBrowser(store.statePath, async (page) => {
      await page.goto(positional[0] as string, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await settle(page, 0, 0);
      writeOut(positional[1] as string, await page.screenshot({ fullPage: named.has("full") }));
    });
    print({ saved: positional[1] });
    return 0;
  }
  if (command === "html" && positional[0] && positional[1]) {
    await withBrowser(store.statePath, async (page) => {
      await page.goto(positional[0] as string, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await settle(page, 0, 0);
      writeOut(positional[1] as string, await page.content());
    });
    print({ saved: positional[1] });
    return 0;
  }
  if (command === "run" && positional[0]) {
    const script = (await import(pathToFileURL(resolve(positional[0])).href)) as { default?: (tools: { page: Page; context: BrowserContext }) => Promise<unknown> };
    if (typeof script.default !== "function") throw new Error("el script tiene que exportar por defecto una función async");
    const run = script.default;
    const result = await withBrowser(store.statePath, async (page, context) => {
      if (positional[1]) await page.goto(positional[1], { waitUntil: "domcontentloaded", timeout: 45_000 });
      return run({ page, context });
    });
    print(result === undefined ? "ok" : result);
    return 0;
  }
  if (command === "login" && positional[0]) {
    const request = store.create({ site: named.get("site") ?? new URL(positional[0]).hostname, url: positional[0], reason: named.get("reason") ?? "", ...(env.JARVIS_TASK_ID ? { taskId: env.JARVIS_TASK_ID } : {}) }, new Date());
    print({ id: request.id, link: LOGIN_PATH(request.id), status: request.status, note: "El dueño ya recibe el aviso con el link. Seguí con otras fuentes y volvé con login-wait." });
    return 0;
  }
  if ((command === "login-status" || command === "login-wait") && positional[0]) {
    const id = positional[0];
    const deadline = Date.now() + (command === "login-wait" ? Number(named.get("minutes") ?? 8) * 60_000 : 0);
    for (;;) {
      const status = store.get(id)?.status ?? "unknown";
      if (status !== "pending" && status !== "open") return print({ id, status }), 0;
      if (Date.now() >= deadline) return print({ id, status }), 0;
      await new Promise((done) => setTimeout(done, WAIT_STEP_MS));
    }
  }
  process.stderr.write(`${USAGE}\n`);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    },
  );
}
