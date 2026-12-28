import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium, devices, webkit, type Browser, type BrowserContext } from "playwright-core";
import { browserPath } from "../studio/capture.js";
import { audit, PageReviewError, type PageReport, type PageShot } from "./page-review.js";
import { MAX_INNER_PAGES, nextPages, pageFamily, pagePath } from "./site-pages.js";

export const SITE_WIDTHS = [320, 390, 430, 768, 1024, 1440, 1920] as const;
/** The view taken with Safari's engine as an iPhone, when this server has that browser. */
export const IPHONE_VIEW = "iPhone con Safari";

export interface SiteRequest {
  url: string;
  /** Whether search engines may list the site; a demo must say they may not. */
  indexable: boolean;
}

const TIMEOUT_MS = 20_000;
const MAX_SHOTS = 8;
const INNER_SHOTS = { phone: 4, computer: 2 } as const;
const MAX_LINKS = 40;
const COMPUTER = 1440;
const WALKED = new Set<number>([390, 1440]);
const MEASURED = new Set<number>([390, 1440]);
const PHONE = 390;
const SLOW_CPU = 4;
const MAX_LCP_MS = 2500;
const MAX_CLS = 0.1;
const MAX_BYTES = 1_500_000;
/** What the host adds to a review version by itself; it is not part of the site. */
const HOST_TOOLS = /^https:\/\/([a-z0-9-]+\.)?vercel\.live\//;

const VITALS = `(() => {
  window.__vitals = { lcp: 0, cls: 0 };
  new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.__vitals.lcp = entry.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
  new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__vitals.cls += entry.value; }).observe({ type: "layout-shift", buffered: true });
})()`;

const LOAD = `(() => {
  const bytes = [...performance.getEntriesByType("navigation"), ...performance.getEntriesByType("resource")].reduce((sum, entry) => sum + (entry.transferSize || 0), 0);
  return { lcp: window.__vitals ? window.__vitals.lcp : 0, cls: window.__vitals ? window.__vitals.cls : 0, bytes };
})()`;

const HEAD = `((indexable) => {
  const out = [];
  const meta = (name) => (document.querySelector('meta[name="' + name + '"]') || document.querySelector('meta[property="' + name + '"]'))?.getAttribute("content")?.trim() || "";
  if (!document.title.trim()) out.push("Falta el <title>.");
  if (!meta("description")) out.push("Falta la meta description.");
  if (!document.documentElement.lang) out.push("Falta el atributo lang en <html>.");
  if (!meta("viewport")) out.push("Falta la meta viewport: en el celular se ve como una página de escritorio achicada.");
  const h1 = document.querySelectorAll("h1").length;
  if (h1 !== 1) out.push("Tiene que haber un solo h1 y hay " + h1 + ".");
  if (!document.querySelector('link[rel="canonical"]')) out.push("Falta la URL canónica.");
  if (!meta("og:image")) out.push("Falta la imagen para compartir (og:image).");
  if (!document.querySelector('link[rel~="icon"]')) out.push("Falta el favicon.");
  const dead = [...document.querySelectorAll("a")].filter((a) => { const href = a.getAttribute("href"); return href === null || href.trim() === "" || href.trim() === "#"; }).length;
  if (dead) out.push(dead + " enlace(s) que no llevan a ningún lado.");
  const missing = [...document.querySelectorAll('a[href^="#"]')].map((a) => a.getAttribute("href").slice(1)).filter((id) => id && !document.getElementById(decodeURIComponent(id)));
  if (missing.length) out.push("Enlaces internos a secciones que no existen: " + [...new Set(missing)].slice(0, 4).join(", ") + ".");
  const hidden = /noindex/i.test(meta("robots"));
  if (indexable && hidden) out.push('La página dice noindex (meta robots) y este sitio tiene que aparecer en los buscadores.');
  if (!indexable && !hidden) out.push('Es un sitio de prueba y los buscadores lo pueden listar: falta <meta name="robots" content="noindex, nofollow"> en cada página y "Disallow: /" en robots.txt.');
  return out;
})`;

const AXE = `axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] }, resultTypes: ["violations"] }).then((result) =>
  result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => "Accesibilidad (" + item.id + "): " + item.help + ". " + item.nodes.length + " elemento(s), por ejemplo " + String(item.nodes[0].target[0]).slice(0, 90) + "."))`;

let axeSource: string | undefined;
const axe = () => (axeSource ??= readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8"));

const height = (width: number) => (width <= 430 ? 844 : width === 768 ? 1024 : width >= 1920 ? 1080 : 900);

interface Visit {
  origin: string;
  url: string;
  indexable: boolean;
  viewport: string;
  /** The window's width; absent, the device of the context keeps its own. */
  width?: number;
  /** Measures the loading on a slow phone. */
  load: boolean;
  /** Checks the basics of the head and what search engines are told. */
  head: boolean;
  axe: boolean;
  /** How many screens are captured going down the page; one is the first screen only. */
  screens: number;
}

interface Visited {
  report: PageReport;
  /** Every link of the page, as written. */
  links: string[];
}

const LINKS = `[...document.querySelectorAll("a[href]")].map((a) => a.getAttribute("href"))`;

async function visit(context: BrowserContext, { origin, url, indexable, viewport, width, load: measured, head, axe: checked, screens }: Visit): Promise<Visited> {
  const problems: string[] = [];
  const outside = new Set<string>();
  const page = await context.newPage();
  try {
    page.setDefaultTimeout(TIMEOUT_MS);
    if (width) await page.setViewportSize({ width, height: height(width) });
    const screen = page.viewportSize()?.height ?? height(width ?? PHONE);
    await page.route("**/*", (route) => {
      const target = route.request().url();
      if (target.startsWith("data:") || target.startsWith("blob:") || target.startsWith(`${origin}/`)) return route.continue();
      if (!HOST_TOOLS.test(target) && route.request().method() === "GET") outside.add(target.slice(0, 80));
      return route.abort();
    });
    page.on("pageerror", (error) => problems.push(`Error de JavaScript: ${error.message.split("\n")[0]!.slice(0, 160)}`));
    page.on("response", (response) => {
      if (response.status() >= 400 && response.url().startsWith(`${origin}/`)) problems.push(`No cargó (${response.status()}): ${new URL(response.url()).pathname.slice(0, 80)}`);
    });
    if (measured) await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: SLOW_CPU });
    const response = await page.goto(url, { waitUntil: "load", timeout: TIMEOUT_MS });
    if (!response?.ok()) throw new PageReviewError(`El sitio respondió ${response?.status() ?? "sin respuesta"}.`);
    await page.waitForTimeout(900);
    const shots: PageShot[] = [{ label: "inicio", png: await page.screenshot({ type: "png" }) }];
    problems.push(...(await audit(page)));
    if (measured) {
      const load = (await page.evaluate(LOAD).catch(() => undefined)) as { lcp: number; cls: number; bytes: number } | undefined;
      if (load && load.lcp > MAX_LCP_MS) problems.push(`Carga lenta en un celular: lo principal aparece a los ${(load.lcp / 1000).toFixed(1)} s (máximo ${MAX_LCP_MS / 1000} s).`);
      if (load && load.cls > MAX_CLS) problems.push(`El contenido se mueve mientras carga (CLS ${load.cls.toFixed(2)}, máximo ${MAX_CLS}): reservá el lugar de imágenes y tipografías.`);
      if (load && load.bytes > MAX_BYTES) problems.push(`La primera carga pesa ${(load.bytes / 1_000_000).toFixed(1)} MB (máximo ${MAX_BYTES / 1_000_000} MB).`);
    }
    if (head) problems.push(...(((await page.evaluate(`${HEAD}(${indexable})`).catch(() => [])) as string[]) ?? []));
    if (checked) {
      await page.addScriptTag({ content: axe() });
      problems.push(...(((await page.evaluate(AXE).catch(() => [])) as string[]) ?? []));
    }
    if (screens > 1) {
      const total = Number(await page.evaluate("document.documentElement.scrollHeight").catch(() => 0));
      const steps = Math.min(screens - 1, Math.max(0, Math.ceil(total / screen) - 1));
      for (let index = 1; index <= steps; index += 1) {
        await page.evaluate(`window.scrollTo(0, ${index * screen})`);
        await page.waitForTimeout(500);
        shots.push({ label: `scroll ${Math.round(((index * screen) / total) * 100)} %`, png: await page.screenshot({ type: "png" }) });
      }
    }
    if (outside.size > 0) problems.push(`Pide recursos de otros sitios (${outside.size}), que hoy no se cargan: ${[...outside].slice(0, 3).join(", ")}. Servilos desde el propio sitio.`);
    const links = ((await page.evaluate(LINKS).catch(() => [])) as unknown[]).filter((link): link is string => typeof link === "string");
    return { report: { viewport, shots, problems: [...new Set(problems)].slice(0, 16) }, links };
  } finally {
    await page.close().catch(() => undefined);
  }
}

const siteContext = (browser: Browser, phone: boolean) => browser.newContext({ deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, locale: "es-AR", serviceWorkers: "block", acceptDownloads: false, bypassCSP: true });

/**
 * The pages behind the home one: one per template, found by following the links as a visitor would, each
 * opened on a phone and on a computer. Then every other link of the site is asked once, and an address
 * that does not exist has to answer 404.
 */
async function innerPages(browser: Browser, origin: string, indexable: boolean, homeLinks: readonly string[]): Promise<PageReport[]> {
  const reports: PageReport[] = [];
  const seen = new Set(["/"]);
  const linked = new Set<string>();
  const paths = (from: string, links: readonly string[]) => links.flatMap((link) => pagePath(origin, from, link) ?? []);
  const queue: string[] = [];
  const follow = (from: string, links: readonly string[]) => {
    const found = paths(from, links);
    for (const path of found) linked.add(path);
    const picked = nextPages(found, seen, MAX_INNER_PAGES - opened - queue.length);
    for (const path of picked) seen.add(path).add(pageFamily(path));
    queue.push(...picked);
  };
  let opened = 0;
  follow("/", homeLinks);
  const phone = await siteContext(browser, true);
  const computer = await siteContext(browser, false);
  try {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      opened += 1;
      const page = { origin, url: `${origin}${path}`, indexable, load: false };
      const small = await visit(phone, { ...page, viewport: `${PHONE} px · ${path}`, width: PHONE, head: true, axe: true, screens: INNER_SHOTS.phone }).catch((error: unknown) => failed(`${PHONE} px · ${path}`, error));
      const wide = await visit(computer, { ...page, viewport: `${COMPUTER} px · ${path}`, width: COMPUTER, head: false, axe: false, screens: INNER_SHOTS.computer }).catch((error: unknown) => failed(`${COMPUTER} px · ${path}`, error));
      reports.push(small.report, wide.report);
      follow(path, small.links);
    }
    const problems: string[] = [];
    for (const path of [...linked].filter((other) => !seen.has(other)).slice(0, MAX_LINKS)) {
      const status = await phone.request.get(`${origin}${path}`, { maxRedirects: 0, timeout: TIMEOUT_MS }).then((response) => response.status(), () => 0);
      if (status === 0 || status >= 400) problems.push(`Enlace roto dentro del sitio (${status || "sin respuesta"}): ${path.slice(0, 80)}`);
    }
    const lost = await phone.request.get(`${origin}/no-existe-${Date.now()}`, { maxRedirects: 0, timeout: TIMEOUT_MS }).then((response) => response.status(), () => 0);
    if (lost === 200) problems.push("Una dirección que no existe responde como si existiera (200): tiene que responder 404 con una página propia que lleve a la portada.");
    if (problems.length > 0) reports.push({ viewport: "enlaces del sitio", shots: [], problems: problems.slice(0, 16) });
    return reports;
  } finally {
    await phone.close().catch(() => undefined);
    await computer.close().catch(() => undefined);
  }
}

const failed = (viewport: string, error: unknown): Visited => ({ report: { viewport, shots: [], problems: [error instanceof PageReviewError ? error.message : "La página no se pudo abrir."] }, links: [] });

/**
 * Opens a published site in the browser at every width a visitor may have and takes what a reviewer looks at:
 * the first screen at each width, every scroll position on a phone and on a computer, and what it measured
 * (layout, errors, accessibility, loading on a slow phone, what search engines are told). The browser only
 * reaches the site's own origin.
 */
export async function auditSite(site: SiteRequest, executablePath = browserPath()): Promise<PageReport[]> {
  const address = new URL(site.url);
  if (address.protocol !== "https:") throw new PageReviewError("Solo se auditan sitios publicados con https.");
  if (!executablePath) throw new PageReviewError("Este servidor no tiene navegador para auditar sitios.");
  const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--hide-scrollbars", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"], env: { PATH: process.env.PATH ?? "/usr/bin", HOME: process.env.HOME ?? "/tmp", TZ: "America/Argentina/Buenos_Aires" } }).catch(() => {
    throw new PageReviewError("Este servidor no tiene navegador para auditar sitios.");
  });
  try {
    const reports: PageReport[] = [];
    let links: string[] = [];
    for (const width of SITE_WIDTHS) {
      const context = await siteContext(browser, width <= 430);
      try {
        await context.addInitScript(VITALS);
        const home = await visit(context, { origin: address.origin, url: address.href, indexable: site.indexable, viewport: `${width} px`, width, load: width === PHONE, head: width === PHONE, axe: MEASURED.has(width), screens: WALKED.has(width) ? MAX_SHOTS : 1 });
        reports.push(home.report);
        if (width === COMPUTER) links = home.links;
      } finally {
        await context.close().catch(() => undefined);
      }
    }
    const iphone = await iphoneVisit(address, site.indexable);
    const inner = await innerPages(browser, address.origin, site.indexable, links).catch(() => []);
    return [...reports, ...(iphone ? [iphone] : []), ...inner];
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/**
 * The same site as an iPhone opens it, with Safari's engine: the whole page captured and the layout
 * checked. Nothing when this server has no WebKit or it could not open the site, so the rest of the
 * audit still counts.
 */
async function iphoneVisit(address: URL, indexable: boolean): Promise<PageReport | undefined> {
  const browser = await webkit.launch().catch(() => undefined);
  if (!browser) return undefined;
  try {
    const context = await browser.newContext({ ...devices["iPhone 15"], deviceScaleFactor: 2, locale: "es-AR", serviceWorkers: "block", acceptDownloads: false, bypassCSP: true });
    return await visit(context, { origin: address.origin, url: address.href, indexable, viewport: IPHONE_VIEW, load: false, head: false, axe: false, screens: MAX_SHOTS }).then((home) => home.report, () => undefined);
  } finally {
    await browser.close().catch(() => undefined);
  }
}
