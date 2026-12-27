import { chromium, type Page } from "playwright-core";
import { browserPath } from "../studio/capture.js";
import { FONT_NAMES } from "./assets.js";

export class PageReviewError extends Error {}

const TIMEOUT_MS = 25_000;
const MAX_SOURCE = 2_500_000;
const MAX_SHOTS = 8;

export const VIEWPORTS = {
  celular: { width: 390, height: 844, scale: 2, mobile: true },
  computadora: { width: 1440, height: 900, scale: 1, mobile: false },
} as const;

export type ViewportName = keyof typeof VIEWPORTS;

export interface PageShot {
  label: string;
  png: Buffer;
}

export interface PageReport {
  /** A named viewport, or the width a published site was opened at. */
  viewport: string;
  shots: PageShot[];
  problems: string[];
}

const AUDIT = `(async () => {
  const out = [];
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth + 2) out.push("Hay scroll horizontal: algo es más ancho que la pantalla (" + root.scrollWidth + " px contra " + root.clientWidth + " px).");
  let cut = 0;
  const samples = new Set();
  const sample = (el) => samples.size < 4 && samples.add("«" + (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 40) + "»");
  for (const el of document.querySelectorAll("body *")) {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const box = el.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue;
    if (el.children.length === 0 && (el.textContent || "").trim() && (box.right > innerWidth + 2 || box.left < -2) && style.position !== "fixed") { cut += 1; sample(el); }
    if ((style.overflow === "hidden" || style.textOverflow === "ellipsis") && el.scrollWidth > el.clientWidth + 2 && (el.textContent || "").trim()) { cut += 1; sample(el); }
  }
  if (cut) out.push(cut + " elemento(s) con texto cortado o fuera de la pantalla: " + [...samples].join(", ") + ".");
  const width = (font) => { const context = document.createElement("canvas").getContext("2d"); context.font = font; return context.measureText("mmmmmmmmmmlliWÑ¿").width; };
  const present = (name) => width('72px "' + name + '", monospace') !== width("72px monospace") || width('72px "' + name + '", serif') !== width("72px serif");
  const missing = new Set();
  const mine = new Set(__LIB__.map((name) => name.toLowerCase()));
  const used = new Set();
  for (const el of document.querySelectorAll('body *')) { if (el.children.length === 0 && (el.textContent || '').trim()) used.add(getComputedStyle(el).fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, '')); }
  await Promise.all([...used].map((name) => document.fonts.load('72px "' + name + '"').catch(() => [])));
  for (const el of document.querySelectorAll("body *")) {
    if (el.children.length > 0 || !(el.textContent || "").trim()) continue;
    const family = getComputedStyle(el).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "");
    if (family && !/^(serif|sans-serif|monospace|system-ui|cursive|fantasy)$/i.test(family) && mine.has(family.toLowerCase()) && !present(family)) missing.add(family);
  }
  if (missing.size) out.push('Tipografía(s) que no cargaron y se ven con una genérica: ' + [...missing].join(", ") + '. Embebelas con <fuentes usar="Familia:400,700"/>.');
  const broken = [...document.images].filter((img) => img.complete && img.naturalWidth === 0).length;
  if (broken) out.push(broken + " imagen(es) que no cargaron.");
  let tiny = 0;
  for (const el of document.querySelectorAll("p,li,span,a,button,h1,h2,h3,h4,label,td")) {
    if (el.children.length === 0 && (el.textContent || "").trim().length > 3) {
      const box = el.getBoundingClientRect();
      if (box.width > 0 && box.height > 0 && parseFloat(getComputedStyle(el).fontSize) < 11) tiny += 1;
    }
  }
  if (tiny) out.push(tiny + " texto(s) de menos de 11 px, difíciles de leer.");
  return out;
})()`;

export async function audit(page: Page): Promise<string[]> {
  await page.evaluate("document.fonts.ready.then(() => true)").catch(() => undefined);
  const found: unknown = await page.evaluate(AUDIT.replace('__LIB__', JSON.stringify(FONT_NAMES()))).catch(() => []);
  return Array.isArray(found) ? found.filter((item): item is string => typeof item === "string") : [];
}

/**
 * Opens a generated page in a locked browser (no network, no files, 25 s) and takes what a reviewer looks at:
 * the first screen, then each scroll position or each slide, on a phone and on a computer, with the errors it found.
 */
export async function reviewPage(input: { html: string; viewport: ViewportName; mode: "scroll" | "slides"; executablePath?: string }): Promise<PageReport> {
  if (input.html.length > MAX_SOURCE) throw new PageReviewError("La página es demasiado grande.");
  const view = VIEWPORTS[input.viewport];
  const executablePath = input.executablePath ?? browserPath();
  if (!executablePath) throw new PageReviewError("Este servidor no tiene navegador para revisar páginas.");
  const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--hide-scrollbars", "--proxy-server=http://127.0.0.1:9", "--host-resolver-rules=MAP * ~NOTFOUND", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"], env: { PATH: process.env.PATH ?? "/usr/bin", HOME: process.env.HOME ?? "/tmp", TZ: "America/Argentina/Buenos_Aires" } }).catch(() => {
    throw new PageReviewError("Este servidor no tiene navegador para revisar páginas.");
  });
  try {
    const context = await browser.newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: view.scale > 1 ? 1.5 : 1, isMobile: view.mobile, hasTouch: view.mobile, locale: "es-AR", serviceWorkers: "block", acceptDownloads: false, javaScriptEnabled: true });
    const blocked: string[] = [];
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith("data:") || url.startsWith("blob:") || url === "about:blank") return route.continue();
      blocked.push(url.slice(0, 80));
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(TIMEOUT_MS);
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(`Error de JavaScript: ${error.message.split("\n")[0]!.slice(0, 160)}`));
    page.on("console", (message) => message.type() === "error" && !message.text().startsWith("Failed to load resource") && problems.push(`Error en la consola: ${message.text().slice(0, 160)}`));
    await page.setContent(input.html, { waitUntil: "load", timeout: TIMEOUT_MS });
    await page.waitForTimeout(900);
    const shots: PageShot[] = [];
    const take = async (label: string) => {
      shots.push({ label, png: await page.screenshot({ type: "png" }) });
    };
    await take("inicio");
    problems.push(...(await audit(page)));
    if (input.mode === "slides") {
      for (let index = 2; index <= MAX_SHOTS; index += 1) {
        const before = await page.evaluate("document.body.innerText.slice(0, 400) + location.hash").catch(() => "");
        await page.keyboard.press("ArrowRight");
        await page.waitForTimeout(900);
        const after = await page.evaluate("document.body.innerText.slice(0, 400) + location.hash").catch(() => "");
        if (before === after && index > 2) break;
        await take(`diapositiva ${index}`);
      }
    } else {
      const total = Number(await page.evaluate("document.documentElement.scrollHeight").catch(() => view.height));
      const steps = Math.min(MAX_SHOTS - 1, Math.max(0, Math.ceil(total / view.height) - 1));
      for (let index = 1; index <= steps; index += 1) {
        await page.evaluate(`window.scrollTo(0, ${index * view.height})`);
        await page.waitForTimeout(1000);
        await take(`scroll ${Math.round(((index * view.height) / total) * 100)} %`);
      }
    }
    if (blocked.length > 0) problems.push(`La página pide recursos de afuera (${blocked.length}), que no se cargan: ${blocked.slice(0, 3).join(", ")}. Tiene que ser autocontenida.`);
    return { viewport: input.viewport, shots, problems: [...new Set(problems)].slice(0, 12) };
  } finally {
    await browser.close().catch(() => undefined);
  }
}
