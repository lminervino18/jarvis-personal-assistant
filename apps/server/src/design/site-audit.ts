import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium, devices, webkit, type Browser, type BrowserContext, type Page } from "playwright-core";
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
  /**
   * The site's panel, when it has one: a link that lets one person choose a password and that person's
   * e-mail, or why the product gave no link. The audit chooses a random password it keeps nowhere.
   */
  panel?: { access: string; email: string } | { problem: string };
}

/** The view that says the audit could not get into the panel, or how far it got. */
export const PANEL_VIEW = "panel";

const TIMEOUT_MS = 20_000;
/** A panel that wakes up with its database takes longer than a page of the site. */
const ENTER_MS = process.env.VITEST ? 4_000 : 45_000;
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
const PANEL_SECTIONS = 4;
const PANEL_SHOTS = 3;
const PANEL_SECTION = /^\/(collections|globals)\/[a-z0-9-]+$/;
/** A screen a product adds to its panel (quick prices, availability), next to the ones every panel has. */
const PANEL_OWN = /^\/(?!(?:account|logout|login|collections|globals|forgot|reset|verify|unauthorized|inactivity|create-first-user)$)[a-z0-9-]+$/;
const PANEL_OWN_SCREENS = 4;
const PANEL_ITEM = /^\/collections\/[a-z0-9-]+\/[a-z0-9-]+$/i;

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

const UNSEEN_WAIT_MS = 1_400;
const UNSEEN = `(() => {
  const gone = (el) => {
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (Number(style.opacity) < 0.05 || style.visibility === "hidden") return true;
      const inset = /^inset\\(([^)]*)\\)/.exec(style.clipPath);
      if (inset && inset[1].split(" ").some((side) => side.trim() === "100%")) return true;
    }
    return false;
  };
  return [...document.querySelectorAll("h1, h2, h3")].filter((el) => {
    const box = el.getBoundingClientRect();
    return el.textContent.trim() && box.height >= 16 && box.width >= 40 && box.top >= 0 && box.bottom <= innerHeight && !el.closest("[aria-hidden=true], [hidden], dialog:not([open])") && gone(el);
  }).map((el) => el.textContent.trim().replace(/\\s+/g, " ").slice(0, 60));
})()`;

/** Headings that are on screen and cannot be seen once every transition had time to end. */
export async function unseen(page: Page): Promise<string[]> {
  const read = async () => ((await page.evaluate(UNSEEN).catch(() => [])) as string[]) ?? [];
  if ((await read()).length === 0) return [];
  await page.waitForTimeout(UNSEEN_WAIT_MS);
  return (await read()).map((title) => `Un título está en pantalla y no se ve («${title}»): quedó oculto esperando una animación que no arranca. No se observa el mismo elemento que se oculta con clip-path, escala u opacidad; se observa su contenedor.`);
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
    problems.push(...(await unseen(page)));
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
        problems.push(...(await unseen(page)));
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

const ownOrigin = (page: Page, origin: string) =>
  page.route("**/*", (route) => {
    const target = route.request().url();
    return target.startsWith("data:") || target.startsWith("blob:") || target.startsWith(`${origin}/`) ? route.continue() : route.abort();
  });

/** What a screen that did not let the person through was telling them, for the report. */
async function said(page: Page): Promise<string> {
  const text = await page
    .locator('[role="alert"], [aria-live="assertive"], [data-sonner-toast], .field-error, .form-error')
    .allInnerTexts()
    .then((texts) => texts.join(" ").replace(/\s+/g, " ").trim().slice(0, 160))
    .catch(() => "");
  if (text) return ` La pantalla decía: «${text}».`;
  const fields = await page.locator('input[type="password"]').count().catch(() => 0);
  return fields === 0 ? " La pantalla no mostró dónde escribir la contraseña." : " La pantalla siguió pidiendo la contraseña sin decir por qué.";
}

/**
 * Follows the link as the invited person would: chooses a password, signs in when the panel asks for it
 * again, and answers the path of the screen it lands on.
 */
async function enterPanel(context: BrowserContext, origin: string, access: string, email: string): Promise<string> {
  const page = await context.newPage();
  let step = "abrir";
  try {
    page.setDefaultTimeout(TIMEOUT_MS);
    await page.setViewportSize({ width: PHONE, height: height(PHONE) });
    await ownOrigin(page, origin);
    const response = await page.goto(access, { waitUntil: "load", timeout: ENTER_MS });
    if (!response?.ok()) throw new PageReviewError(`El enlace de acceso al panel respondió ${response?.status() ?? "sin respuesta"}.`);
    const password = randomBytes(24).toString("base64url");
    const passwords = page.locator('input[type="password"]');
    const write = async () => {
      for (let index = 0; index < (await passwords.count()); index += 1) await passwords.nth(index).fill(password);
    };
    const kept = async () => {
      for (let index = 0; index < (await passwords.count()); index += 1) if ((await passwords.nth(index).inputValue()) !== password) return false;
      return true;
    };
    const submit = async () => {
      await passwords.first().waitFor({ state: "visible", timeout: ENTER_MS });
      await page.waitForLoadState("networkidle", { timeout: TIMEOUT_MS }).catch(() => undefined);
      const from = page.url();
      await write();
      await page.waitForTimeout(400);
      if (!(await kept())) await write();
      await passwords.last().press("Enter");
      await page.waitForURL((url) => url.href !== from, { timeout: ENTER_MS });
      await page.waitForLoadState("load");
      await page.waitForTimeout(1500);
    };
    step = "elegir una contraseña con";
    await submit();
    if ((await passwords.count()) > 0) {
      step = "entrar con la contraseña recién elegida después de";
      await page.locator('input[type="email"], input[name="email"]').first().fill(email);
      await submit();
    }
    if ((await passwords.count()) > 0) throw new PageReviewError("Después de elegir la contraseña con el enlace de acceso, el panel no dejó entrar.");
    return new URL(page.url()).pathname.replace(/(.)\/$/, "$1");
  } catch (error) {
    if (error instanceof PageReviewError) throw error;
    throw new PageReviewError(`El panel no dejó ${step} el enlace de acceso.${await said(page)}`);
  } finally {
    await page.close().catch(() => undefined);
  }
}

/** One screen of the panel as the person who signed in sees it: its captures going down and whether it opened, failed or does not fit the width. */
async function panelVisit(context: BrowserContext, origin: string, path: string, width: number): Promise<Visited> {
  const viewport = `${width} px · ${PANEL_VIEW} ${path}`;
  const problems: string[] = [];
  const page = await context.newPage();
  try {
    page.setDefaultTimeout(TIMEOUT_MS);
    await page.setViewportSize({ width, height: height(width) });
    await ownOrigin(page, origin);
    page.on("response", (response) => {
      if (response.status() >= 500 && response.url().startsWith(`${origin}/`)) problems.push(`El panel falló (${response.status()}) en ${new URL(response.url()).pathname.slice(0, 80)}`);
    });
    const response = await page.goto(`${origin}${path}`, { waitUntil: "load", timeout: TIMEOUT_MS });
    if (!response?.ok()) throw new PageReviewError(`El panel respondió ${response?.status() ?? "sin respuesta"} en ${path}.`);
    await page.waitForTimeout(1500);
    if ((await page.locator('input[type="password"]').count()) > 0) throw new PageReviewError(`El panel pidió entrar de nuevo al abrir ${path}.`);
    const shots: PageShot[] = [{ label: "inicio", png: await page.screenshot({ type: "png" }) }];
    if (Number(await page.evaluate("document.documentElement.scrollWidth").catch(() => 0)) > width + 2) problems.push(`El panel se desborda de costado a ${width} px en ${path}: hay que poder usarlo sin mover la pantalla hacia los lados.`);
    const screen = height(width);
    const total = Number(await page.evaluate("document.documentElement.scrollHeight").catch(() => 0));
    for (let index = 1; index <= Math.min(PANEL_SHOTS - 1, Math.max(0, Math.ceil(total / screen) - 1)); index += 1) {
      await page.evaluate(`window.scrollTo(0, ${index * screen})`);
      await page.waitForTimeout(500);
      shots.push({ label: `scroll ${Math.round(((index * screen) / total) * 100)} %`, png: await page.screenshot({ type: "png" }) });
    }
    const links = ((await page.evaluate(LINKS).catch(() => [])) as unknown[]).filter((link): link is string => typeof link === "string");
    return { report: { viewport, shots, problems: [...new Set(problems)].slice(0, 8) }, links };
  } catch (error) {
    return failed(viewport, error);
  } finally {
    await page.close().catch(() => undefined);
  }
}

/**
 * The panel of a site, entered with a real access link: its first screen, each of its sections and one
 * thing to edit on a phone, and the first screen and that thing on a computer. A link that does not let
 * a person in is the problem it reports.
 */
export async function panelPages(browser: Browser, origin: string, panel: NonNullable<SiteRequest["panel"]>): Promise<PageReport[]> {
  const stopped = (problem: string): PageReport[] => [{ viewport: PANEL_VIEW, shots: [], problems: [problem] }];
  if ("problem" in panel) return stopped(panel.problem);
  if (!panel.access.startsWith(`${origin}/`)) return stopped("El enlace de acceso al panel lleva a otro sitio.");
  const phone = await siteContext(browser, true);
  try {
    const home = await enterPanel(phone, origin, panel.access, panel.email);
    const inside = (from: string, links: readonly string[], kind: RegExp) => [...new Set(links.flatMap((link) => pagePath(origin, from, link) ?? []))].filter((path) => path.startsWith(`${home}/`) && kind.test(path.slice(home.length)) && !path.endsWith("/create"));
    const first = await panelVisit(phone, origin, home, PHONE);
    const reports = [first.report];
    let item: string | undefined;
    for (const section of inside(home, first.links, PANEL_SECTION).slice(0, PANEL_SECTIONS)) {
      const opened = await panelVisit(phone, origin, section, PHONE);
      reports.push(opened.report);
      item ??= inside(section, opened.links, PANEL_ITEM)[0];
    }
    if (item) reports.push((await panelVisit(phone, origin, item, PHONE)).report);
    for (const own of inside(home, first.links, PANEL_OWN).slice(0, PANEL_OWN_SCREENS)) reports.push((await panelVisit(phone, origin, own, PHONE)).report);
    const computer = await browser.newContext({ locale: "es-AR", serviceWorkers: "block", acceptDownloads: false, bypassCSP: true, storageState: await phone.storageState() });
    try {
      for (const path of [home, ...(item ? [item] : [])]) reports.push((await panelVisit(computer, origin, path, COMPUTER)).report);
    } finally {
      await computer.close().catch(() => undefined);
    }
    return reports;
  } catch (error) {
    return stopped(error instanceof PageReviewError ? error.message : "El panel no se pudo abrir.");
  } finally {
    await phone.close().catch(() => undefined);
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
    const panel = site.panel ? await panelPages(browser, address.origin, site.panel) : [];
    const motion = await motionPages(browser, address.origin, address.href).catch(() => []);
    return [...reports, ...(iphone ? [iphone] : []), ...motion, ...inner, ...panel];
  } finally {
    await browser.close().catch(() => undefined);
  }
}

export const STILL_VIEW = "movimiento reducido";
export const NO_WEBGL_VIEW = "sin WebGL";
const SETTLE_MS = 1_800;
const STILL_GAP_MS = 600;
const MIN_TEXT = 40;
const NO_WEBGL = `(() => {
  const refuse = (proto) => {
    const real = proto.getContext;
    proto.getContext = function (kind, ...rest) {
      if (/webgl|webgpu/i.test(String(kind))) { window.__asked3d = true; return null; }
      return real.call(this, kind, ...rest);
    };
  };
  refuse(HTMLCanvasElement.prototype);
  if (window.OffscreenCanvas) refuse(OffscreenCanvas.prototype);
  try { Object.defineProperty(Navigator.prototype, "gpu", { get() { window.__asked3d = true; return undefined; } }); } catch {}
})()`;

async function confined(context: BrowserContext, origin: string, url: string, width: number, problems: string[]): Promise<Page> {
  const page = await context.newPage();
  page.setDefaultTimeout(TIMEOUT_MS);
  await page.setViewportSize({ width, height: height(width) });
  await page.route("**/*", (route) => {
    const target = route.request().url();
    return target.startsWith("data:") || target.startsWith("blob:") || target.startsWith(`${origin}/`) ? route.continue() : route.abort();
  });
  page.on("pageerror", (error) => problems.push(`Error de JavaScript: ${error.message.split("\n")[0]!.slice(0, 160)}`));
  const response = await page.goto(url, { waitUntil: "load", timeout: TIMEOUT_MS });
  if (!response?.ok()) throw new PageReviewError(`El sitio respondió ${response?.status() ?? "sin respuesta"}.`);
  await page.waitForTimeout(SETTLE_MS);
  return page;
}

const stops = async (page: Page, screen: number): Promise<number[]> => {
  const total = Number(await page.evaluate("document.documentElement.scrollHeight").catch(() => 0));
  const last = Math.max(0, total - screen);
  return [...new Set([0, Math.round(last / 2), last])];
};

async function stillVisit(browser: Browser, origin: string, url: string, width: number): Promise<PageReport> {
  const viewport = `${width} px · ${STILL_VIEW}`;
  const context = await browser.newContext({ deviceScaleFactor: 1, isMobile: width <= 430, hasTouch: width <= 430, reducedMotion: "reduce", locale: "es-AR", serviceWorkers: "block", acceptDownloads: false, bypassCSP: true });
  const problems: string[] = [];
  const shots: PageShot[] = [];
  try {
    const page = await confined(context, origin, url, width, problems);
    for (const top of await stops(page, height(width))) {
      await page.evaluate(`window.scrollTo(0, ${top})`);
      await page.waitForTimeout(SETTLE_MS);
      const before = await page.screenshot({ type: "png" });
      await page.waitForTimeout(STILL_GAP_MS);
      const after = await page.screenshot({ type: "png" });
      shots.push({ label: `quieto en ${top} px`, png: after });
      if (!before.equals(after)) problems.push(`Con «reducir movimiento» activado algo se sigue moviendo solo a ${top} px del inicio (dos capturas con ${STILL_GAP_MS} ms de diferencia no son iguales): con esa preferencia la página queda quieta, con el estado final a la vista.`);
    }
    return { viewport, shots, problems: [...new Set(problems)].slice(0, 8) };
  } catch (error) {
    return failed(viewport, error).report;
  } finally {
    await context.close().catch(() => undefined);
  }
}

async function noWebglVisit(browser: Browser, origin: string, url: string): Promise<PageReport | undefined> {
  const context = await siteContext(browser, false);
  const problems: string[] = [];
  const shots: PageShot[] = [];
  try {
    await context.addInitScript(NO_WEBGL);
    const page = await confined(context, origin, url, COMPUTER, problems);
    for (const top of await stops(page, height(COMPUTER))) {
      await page.evaluate(`window.scrollTo(0, ${top})`);
      await page.waitForTimeout(SETTLE_MS);
      shots.push({ label: `sin WebGL en ${top} px`, png: await page.screenshot({ type: "png" }) });
    }
    if (!(await page.evaluate("window.__asked3d === true").catch(() => false))) return undefined;
    const text = String(await page.evaluate("document.body.innerText").catch(() => "")).trim();
    if (text.length < MIN_TEXT) problems.push("Sin WebGL la página queda sin contenido: cada escena necesita su imagen fija de respaldo y el texto tiene que estar en el HTML.");
    return { viewport: `${COMPUTER} px · ${NO_WEBGL_VIEW}`, shots, problems: [...new Set(problems)].slice(0, 8) };
  } catch (error) {
    return failed(`${COMPUTER} px · ${NO_WEBGL_VIEW}`, error).report;
  } finally {
    await context.close().catch(() => undefined);
  }
}

/**
 * How the home page behaves for a visitor who asked for less motion, on a phone and on a computer (it has
 * to stay still), and, when the page draws with WebGL, how it looks in a browser that has none.
 */
export async function motionPages(browser: Browser, origin: string, url: string): Promise<PageReport[]> {
  const still = [await stillVisit(browser, origin, url, PHONE), await stillVisit(browser, origin, url, COMPUTER)];
  const flat = await noWebglVisit(browser, origin, url);
  return [...still, ...(flat ? [flat] : [])];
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
