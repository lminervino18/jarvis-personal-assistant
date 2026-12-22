import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { join } from "node:path";
import type { Capture, CaptureStep } from "@jarvis/contracts";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Locator, type Page, type Route } from "playwright-core";
import type { Exec } from "../videos/video-qa.js";
import { isPrivateAddress, parsePublicUrl } from "../web/safe-fetch.js";
import { DemoApps } from "./demo/server.js";

/** A recording that could not be made; the reason is something the planner can fix by writing other steps. */
export class CaptureError extends Error {}

const STEP_TIMEOUT_MS = 7000;
const FIND_TIMEOUT_MS = 15_000;
const FRAME_FLOOR_MS = 34;

const VIEWPORTS = {
  phone: { width: 390, height: 844, scale: 2, mobile: true },
  desktop: { width: 1440, height: 900, scale: 1, mobile: false },
} as const;

const CURSOR_SCRIPT = (phone: boolean) => `(() => {
  const make = () => {
    if (document.getElementById("__cur")) return;
    const host = document.createElement("div");
    host.id = "__cur";
    host.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none";
    host.innerHTML = ${phone ? `'<div id="__dot" style="position:absolute;left:-17px;top:-17px;width:34px;height:34px;border-radius:50%;background:rgba(40,40,40,.28);border:2px solid rgba(255,255,255,.85);box-shadow:0 2px 10px rgba(0,0,0,.25);transition:transform .12s"></div>'` : `'<svg id="__dot" width="26" height="30" viewBox="0 0 26 30" style="position:absolute;left:-2px;top:-2px;filter:drop-shadow(0 2px 4px rgba(0,0,0,.35));transition:transform .1s;transform-origin:3px 3px"><path d="M3 2 L3 22 L8.5 17.5 L12.5 26 L16 24.5 L12 16.5 L19 16 Z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>'`};
    (document.documentElement || document.body).appendChild(host);
    const dot = host.firstChild;
    addEventListener("mousemove", (e) => { host.style.transform = "translate(" + e.clientX + "px," + e.clientY + "px)"; }, true);
    addEventListener("mousedown", (e) => {
      dot.style.transform = "scale(.8)";
      const ring = document.createElement("div");
      ring.style.cssText = "position:absolute;left:-26px;top:-26px;width:52px;height:52px;border-radius:50%;border:3px solid rgba(255,255,255,.9);background:rgba(120,120,120,.18);animation:__rip .55s ease-out forwards";
      host.appendChild(ring);
      setTimeout(() => ring.remove(), 600);
    }, true);
    addEventListener("mouseup", () => { dot.style.transform = "scale(1)"; }, true);
    const style = document.createElement("style");
    style.textContent = "@keyframes __rip{from{transform:scale(.3);opacity:1}to{transform:scale(1.5);opacity:0}}";
    document.head.appendChild(style);
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", make); else make();
})();`;

function findBinary(folder: string, depth: number): string | undefined {
  if (depth < 0 || !existsSync(folder)) return undefined;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isFile() && entry.name === "chrome-headless-shell") return path;
    if (entry.isDirectory()) {
      const found = findBinary(path, depth - 1);
      if (found) return found;
    }
  }
  return undefined;
}

/** The headless browser Remotion already installs for rendering, or the one named by CAPTURE_BROWSER. */
export function browserPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.CAPTURE_BROWSER && existsSync(env.CAPTURE_BROWSER)) return env.CAPTURE_BROWSER;
  return findBinary(join(process.cwd(), "node_modules", ".remotion", "chrome-headless-shell"), 4);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const easeInOut = (p: number) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2);

export interface RecordDeps {
  exec: Exec;
  dir: string;
  /** Public pages the owner named for this video; nothing else outside the demo apps can be recorded. */
  allowedUrls: readonly string[];
  resolve?: (host: string) => Promise<string[]>;
  executablePath?: string;
  /** Fires with each capture's id as its recording starts, for tests. */
  onStart?: (id: string) => void;
}

async function publicHost(host: string, resolve: (host: string) => Promise<string[]>, cache: Map<string, boolean>): Promise<boolean> {
  const known = cache.get(host);
  if (known !== undefined) return known;
  const ok = await resolve(host).then(
    (addresses) => addresses.length > 0 && addresses.every((address) => !isPrivateAddress(address)),
    () => false,
  );
  cache.set(host, ok);
  return ok;
}

class Recorder {
  private frames = 0;
  private stopped = false;
  private broken = false;
  private readonly times: number[] = [];
  private started = 0;
  private loop: Promise<void> | undefined;

  constructor(private readonly cdp: CDPSession, private readonly dir: string, private readonly clip: { x: number; y: number; width: number; height: number; scale: number }) {
    mkdirSync(dir, { recursive: true });
  }

  start(): void {
    this.started = Date.now();
    this.loop = this.run();
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      const at = Date.now();
      const shot = await this.cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 88, fromSurface: true, clip: this.clip }).catch(() => undefined);
      if (!shot) {
        this.broken = !this.stopped;
        break;
      }
      this.times.push(at - this.started);
      writeFileSync(join(this.dir, `f${String(this.frames).padStart(5, "0")}.jpg`), Buffer.from(shot.data, "base64"));
      this.frames += 1;
      const spent = Date.now() - at;
      if (spent < FRAME_FLOOR_MS) await sleep(FRAME_FLOOR_MS - spent);
    }
  }

  elapsed(): number {
    return Date.now() - this.started;
  }

  async finish(totalMs: number, output: string, exec: Exec): Promise<void> {
    this.stopped = true;
    await this.loop;
    if (this.broken) throw new CaptureError("el navegador dejó de responder durante la grabación");
    if (this.frames === 0) throw new CaptureError("el navegador no devolvió ninguna imagen");
    const lines: string[] = [];
    for (let index = 0; index < this.frames; index += 1) {
      const next = index + 1 < this.frames ? this.times[index + 1]! : totalMs;
      lines.push(`file 'f${String(index).padStart(5, "0")}.jpg'`, `duration ${(Math.max(1, next - this.times[index]!) / 1000).toFixed(3)}`);
    }
    lines.push(`file 'f${String(this.frames - 1).padStart(5, "0")}.jpg'`);
    const list = join(this.dir, "frames.txt");
    writeFileSync(list, `${lines.join("\n")}\n`);
    await exec("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-r", "30", "-fps_mode", "cfr", "-pix_fmt", "yuv420p", "-t", (totalMs / 1000).toFixed(3), "-c:v", "libx264", "-crf", "16", "-preset", "veryfast", "-movflags", "+faststart", output]);
  }
}

function locate(page: Page, step: Extract<CaptureStep, { do: "click" | "hover" | "fill" }>): Locator[] {
  const candidates: Locator[] = [];
  if (step.selector) candidates.push(page.locator(step.selector));
  if (step.text) candidates.push(page.getByRole("button", { name: step.text }), page.getByRole("link", { name: step.text }), page.getByText(step.text));
  if (step.label) candidates.push(page.getByLabel(step.label), page.getByPlaceholder(step.label), page.getByRole("textbox", { name: step.label }));
  return candidates;
}

async function find(page: Page, step: Extract<CaptureStep, { do: "click" | "hover" | "fill" }>, nth: number): Promise<Locator> {
  const until = Date.now() + FIND_TIMEOUT_MS;
  const candidates = locate(page, step);
  if (candidates.length === 0) throw new CaptureError("el paso no dice a qué elemento apunta (text, label o selector)");
  while (Date.now() < until) {
    for (const candidate of candidates) {
      const visible = candidate.filter({ visible: true });
      if ((await visible.count().catch(() => 0)) > nth) return visible.nth(nth);
    }
    await sleep(150);
  }
  throw new CaptureError(`no apareció «${step.text ?? step.label ?? step.selector}» en pantalla`);
}

async function moveTo(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const duration = Math.min(900, 260 + distance * 0.9);
  const frames = Math.max(6, Math.round(duration / 16));
  for (let i = 1; i <= frames; i += 1) {
    const p = easeInOut(i / frames);
    await page.mouse.move(from.x + (to.x - from.x) * p, from.y + (to.y - from.y) * p);
    await sleep(16);
  }
}

class Pointer {
  at = { x: 40, y: 40 };
  constructor(private readonly page: Page) {}

  async toElement(locator: Locator): Promise<{ x: number; y: number }> {
    await locator.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => undefined);
    await sleep(120);
    const box = await locator.boundingBox();
    if (!box) throw new CaptureError("el elemento no tiene una posición visible");
    const target = { x: box.x + box.width / 2, y: box.y + Math.min(box.height / 2, 40) };
    await moveTo(this.page, this.at, target);
    this.at = target;
    return target;
  }

  async click(locator: Locator): Promise<void> {
    await this.toElement(locator);
    await sleep(140);
    await this.page.mouse.down();
    await sleep(90);
    await this.page.mouse.up();
    await sleep(380);
  }
}

async function runStep(page: Page, pointer: Pointer, step: CaptureStep): Promise<void> {
  switch (step.do) {
    case "wait":
      return sleep(step.ms);
    case "click":
      return pointer.click(await find(page, step, step.nth ?? 0));
    case "hover":
      await pointer.toElement(await find(page, step, 0));
      return sleep(300);
    case "fill": {
      await pointer.click(await find(page, step, 0));
      await page.keyboard.type(step.value, { delay: step.perCharMs ?? 70 });
      return sleep(250);
    }
    case "press":
      await page.keyboard.press(step.key);
      return sleep(300);
    case "scroll":
      await page.evaluate(`new Promise((done) => {
        const by = ${step.by}, ms = ${step.ms}, start = performance.now(), from = window.scrollY;
        const tick = (now) => {
          const p = Math.min(1, (now - start) / ms);
          window.scrollTo(0, from + by * (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2));
          if (p < 1) requestAnimationFrame(tick); else done();
        };
        requestAnimationFrame(tick);
      })`);
      return sleep(250);
  }
}

const bareHost = (host: string): string => host.replace(/^www\./, "");

async function guard(context: BrowserContext, origin: string, demoBase: string | undefined, resolve: (host: string) => Promise<string[]>): Promise<void> {
  const cache = new Map<string, boolean>();
  const start = new URL(origin);
  await context.routeWebSocket(/.*/, (socket) => void socket.close());
  await context.route("**/*", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.protocol === "data:" || url.protocol === "blob:" || url.protocol === "about:") return route.continue();
    if (url.protocol !== "http:" && url.protocol !== "https:") return route.abort();
    if (request.isNavigationRequest() && url.origin !== origin && !(bareHost(url.hostname) === bareHost(start.hostname) && url.protocol === start.protocol)) return route.abort();
    if (demoBase && url.origin === demoBase) return route.continue();
    if (!(await publicHost(url.hostname, resolve, cache))) return route.abort();
    return route.continue();
  });
}

async function recordOne(browser: Browser, capture: Capture, url: string, demoBase: string | undefined, deps: RecordDeps, ready: () => Promise<void>): Promise<string> {
  const size = VIEWPORTS[capture.viewport];
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: size.scale,
    isMobile: size.mobile,
    hasTouch: size.mobile,
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  const frames = join(deps.dir, `${capture.id}-frames`);
  const output = join(deps.dir, `${capture.id}.mp4`);
  try {
    const origin = new URL(url).origin;
    await guard(context, origin, demoBase, deps.resolve ?? ((host) => lookup(host, { all: true }).then((all) => all.map((item) => item.address))));
    await context.addInitScript(CURSOR_SCRIPT(capture.viewport === "phone"));
    const page = await context.newPage();
    page.setDefaultTimeout(STEP_TIMEOUT_MS);
    await page.goto(url, { waitUntil: "load", timeout: 15_000 }).catch(() => {
      throw new CaptureError(`no pude abrir ${new URL(url).host}`);
    });
    await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => undefined);
    await page.evaluate("document.fonts ? document.fonts.ready.then(() => true) : true").catch(() => undefined);
    const cdp = await context.newCDPSession(page);
    const recorder = new Recorder(cdp, frames, { x: 0, y: 0, width: size.width, height: size.height, scale: size.scale });
    await ready();
    recorder.start();
    deps.onStart?.(capture.id);
    const pointer = new Pointer(page);
    await page.mouse.move(pointer.at.x, pointer.at.y);
    for (const [index, step] of capture.steps.entries()) {
      try {
        await runStep(page, pointer, step);
      } catch (error) {
        const detail = error instanceof Error ? error.message.split("\n")[0] : "falló";
        throw new CaptureError(`captura «${capture.id}», paso ${index + 1} (${step.do}): ${detail}`);
      }
      if (recorder.elapsed() > capture.durationMs) throw new CaptureError(`captura «${capture.id}»: los pasos tardan más que la grabación (${capture.durationMs / 1000} s); acortá los pasos o alargá durationMs`);
    }
    await sleep(Math.max(0, capture.durationMs - recorder.elapsed()));
    await recorder.finish(capture.durationMs, output, deps.exec);
    return output;
  } finally {
    await context.close().catch(() => undefined);
    rmSync(frames, { recursive: true, force: true });
  }
}

/** Records every capture of a plan at the same time, each in its own browser window, and returns the MP4 of each. */
export async function recordCaptures(captures: readonly Capture[], deps: RecordDeps): Promise<Record<string, string>> {
  if (captures.length === 0) return {};
  const executablePath = deps.executablePath ?? browserPath();
  if (!executablePath) throw new CaptureError("este servidor no tiene navegador para grabar aplicaciones");
  mkdirSync(deps.dir, { recursive: true });
  const demo = captures.some((capture) => "demo" in capture.source) ? new DemoApps() : undefined;
  const base = await demo?.start();
  const urls = captures.map((capture) => {
    if ("demo" in capture.source) return `${base}${demo!.pathOf(capture.source.demo)}`;
    const parsed = parsePublicUrl(capture.source.url);
    if (!parsed) throw new CaptureError(`captura «${capture.id}»: la dirección no es una página pública`);
    if (!deps.allowedUrls.some((allowed) => parsePublicUrl(allowed)?.origin === parsed.origin)) throw new CaptureError(`captura «${capture.id}»: solo se pueden grabar las aplicaciones que el dueño nombró en el pedido`);
    return parsed.href;
  });
  const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars", "--force-color-profile=srgb"], env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: deps.dir, TZ: "America/Argentina/Buenos_Aires" } });
  try {
    demo?.reset();
    let waiting = captures.length;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const ready = async () => {
      waiting -= 1;
      if (waiting === 0) release();
      await gate;
    };
    const failed = (error: unknown) => {
      release();
      return Promise.reject(error);
    };
    const files = await Promise.all(captures.map((capture, index) => recordOne(browser, capture, urls[index]!, base, deps, ready).catch(failed)));
    return Object.fromEntries(captures.map((capture, index) => [capture.id, files[index]!]));
  } finally {
    await browser.close().catch(() => undefined);
    await demo?.stop();
  }
}

const OUTLINE_SCRIPT = `(() => {
  const clean = (t) => (t || "").replace(/\\s+/g, " ").trim().slice(0, 70);
  const seen = new Set();
  const out = [];
  const add = (kind, text) => { const line = kind + ": " + text; if (text && !seen.has(line) && out.length < 60) { seen.add(line); out.push(line); } };
  document.querySelectorAll("h1,h2,h3").forEach((e) => add("título", clean(e.textContent)));
  document.querySelectorAll("button,[role=button],a[href]").forEach((e) => { const r = e.getBoundingClientRect(); if (r.width > 0 && r.height > 0) add(e.tagName === "A" ? "enlace" : "botón", clean(e.textContent || e.getAttribute("aria-label"))); });
  document.querySelectorAll("input,textarea,select").forEach((e) => add("campo", clean(e.getAttribute("placeholder") || e.getAttribute("aria-label") || e.name)));
  return out.join("\\n");
})()`;

/** What a public page shows (titles, buttons, links and fields), so the planner can write steps with the real texts. Never throws: an unreachable page just has no outline. */
export async function outlineOf(url: string, deps: { allowedUrls: readonly string[]; resolve?: (host: string) => Promise<string[]>; executablePath?: string }): Promise<string | undefined> {
  const parsed = parsePublicUrl(url);
  const executablePath = deps.executablePath ?? browserPath();
  if (!parsed || !executablePath || !deps.allowedUrls.some((allowed) => parsePublicUrl(allowed)?.origin === parsed.origin)) return undefined;
  const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-dev-shm-usage"], env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } }).catch(() => undefined);
  if (!browser) return undefined;
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, locale: "es-AR", serviceWorkers: "block" });
    await guard(context, parsed.origin, undefined, deps.resolve ?? ((host) => lookup(host, { all: true }).then((all) => all.map((item) => item.address))));
    const page = await context.newPage();
    await page.goto(parsed.href, { waitUntil: "load", timeout: 15_000 });
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => undefined);
    const text = await page.evaluate(OUTLINE_SCRIPT);
    return typeof text === "string" && text ? text : undefined;
  } catch {
    return undefined;
  } finally {
    await browser.close().catch(() => undefined);
  }
}
