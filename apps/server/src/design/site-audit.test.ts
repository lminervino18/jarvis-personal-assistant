import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserPath } from "../studio/capture.js";
import { motionPages, NO_WEBGL_VIEW, panelPages, unseen } from "./site-audit.js";

const page = (body: string) => `<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Panel</title></head><body>${body}</body></html>`;
const CHOOSE = page(`<form onsubmit="event.preventDefault(); fetch('/api/reset', { method: 'POST' }).then(() => { location.href = '/admin'; })"><input type="password" name="password"><input type="password" name="confirm-password"><button type="submit">Guardar</button></form>`);
const REFUSES = page(`<form onsubmit="event.preventDefault(); document.querySelector('[role=alert]').textContent = 'La contraseña es demasiado corta'"><input type="password" name="password"><button type="submit">Guardar</button></form><p role="alert"></p>`);
const SIGN_IN = page(`<form method="post" action="/api/login"><input type="email" name="email"><input type="password" name="password"><button type="submit">Entrar</button></form>`);
const HOME = page(`<h1>Panel</h1><a href="/admin/collections/obras">Obras</a><a href="/admin/collections/obras/create">Nueva</a><a href="/admin/globals/contacto">Contacto</a><a href="/admin/precios">Precios</a><a href="/admin/logout">Salir</a><a href="/">Ver el sitio</a>`);
const PRICES = page(`<h1>Precios</h1><label>Muzzarella <input inputmode="numeric" value="9500"></label>`);
const LIST = page(`<h1>Obras</h1><div style="width: 900px">tabla ancha</div><a href="/admin/collections/obras/7">Casa de patio</a>`);
const ITEM = page(`<h1>Casa de patio</h1><div style="height: 2000px">campos</div>`);

/** A panel that signs a person in when they choose a password, or only after they sign in with it when `signsIn` is false. */
function fakePanel(signsIn: boolean): Server {
  const seen: string[] = [];
  return createServer((request, response) => {
    const path = request.url ?? "/";
    const inside = (request.headers.cookie ?? "").includes("session=1");
    const html = (body: string, status = 200) => response.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(body);
    seen.push(path);
    if (path === "/admin/reset/vencido") return html(page("vencido"), 404);
    if (path === "/admin/reset/rechaza") return html(REFUSES);
    if (path.startsWith("/admin/reset/")) return html(CHOOSE);
    if (path === "/api/reset") return response.writeHead(200, signsIn ? { "set-cookie": "session=1; Path=/" } : {}).end("{}");
    if (path === "/api/login") return response.writeHead(303, { "set-cookie": "session=1; Path=/", location: "/admin" }).end();
    if (path === "/admin/login") return html(SIGN_IN);
    if (!inside) return response.writeHead(302, { location: "/admin/login" }).end();
    if (path === "/admin") return html(HOME);
    if (path === "/admin/collections/obras") return html(LIST);
    if (path === "/admin/collections/obras/7") return html(ITEM);
    if (path === "/admin/precios") return html(PRICES);
    return html(page("roto"), 500);
  });
}

const executablePath = browserPath();

describe.skipIf(!executablePath)("the audit of a site's panel", () => {
  let browser: Browser;
  const servers: Server[] = [];
  const serve = async (signsIn: boolean) => {
    const server = fakePanel(signsIn);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  beforeAll(async () => {
    browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), args: ["--no-sandbox"] });
  });
  afterAll(async () => {
    await browser.close();
    for (const server of servers) server.close();
  });

  it("enters with the access link, walks the panel on a phone and on a computer, and says what does not open or fit", async () => {
    const origin = await serve(true);
    const reports = await panelPages(browser, origin, { access: `${origin}/admin/reset/sintetico`, email: "auditoria@example.com" });
    expect(reports.map((report) => report.viewport)).toEqual(["390 px · panel /admin", "390 px · panel /admin/collections/obras", "390 px · panel /admin/globals/contacto", "390 px · panel /admin/collections/obras/7", "390 px · panel /admin/precios", "1440 px · panel /admin", "1440 px · panel /admin/collections/obras/7"]);
    expect(reports[0]).toMatchObject({ problems: [] });
    expect(reports[0]?.shots).toHaveLength(1);
    expect(reports[1]?.problems).toEqual([expect.stringMatching(/se desborda de costado a 390 px/)]);
    expect(reports[2]).toMatchObject({ shots: [], problems: ["El panel respondió 500 en /admin/globals/contacto."] });
    expect(reports[3]?.shots).toHaveLength(3);
    expect(reports[4]).toMatchObject({ problems: [] });
    expect(reports[6]?.problems).toEqual([]);
  }, 60_000);

  it("signs in with the password it chose when the panel asks for it", async () => {
    const origin = await serve(false);
    const reports = await panelPages(browser, origin, { access: `${origin}/admin/reset/sintetico`, email: "auditoria@example.com" });
    expect(reports[0]).toMatchObject({ viewport: "390 px · panel /admin", problems: [] });
  }, 60_000);

  it("reports a link that lets nobody in, one that leads elsewhere and a product that gave none", async () => {
    const origin = await serve(true);
    expect(await panelPages(browser, origin, { access: `${origin}/admin/reset/vencido`, email: "auditoria@example.com" })).toEqual([{ viewport: "panel", shots: [], problems: ["El enlace de acceso al panel respondió 404."] }]);
    expect(await panelPages(browser, origin, { access: `${origin}/admin/reset/rechaza`, email: "auditoria@example.com" })).toEqual([{ viewport: "panel", shots: [], problems: ["El panel no dejó elegir una contraseña con el enlace de acceso. La pantalla decía: «La contraseña es demasiado corta»."] }]);
    expect(await panelPages(browser, origin, { access: "https://otro.example.test/admin/reset/x", email: "auditoria@example.com" })).toEqual([{ viewport: "panel", shots: [], problems: ["El enlace de acceso al panel lleva a otro sitio."] }]);
    expect(await panelPages(browser, origin, { problem: "El panel no dio el enlace de acceso." })).toEqual([{ viewport: "panel", shots: [], problems: ["El panel no dio el enlace de acceso."] }]);
  }, 60_000);
});

const QUIET = page(`<h1>Estudio quieto</h1><p>Una página que respeta la preferencia de movimiento reducido y no dibuja nada en 3D.</p><style>@keyframes gira { to { transform: rotate(360deg) } } .gira { width: 40px; height: 40px; background: #333; animation: gira 1s linear infinite } @media (prefers-reduced-motion: reduce) { .gira { animation: none } }</style><div class="gira"></div>`);
const RESTLESS = page(`<h1>Estudio inquieto</h1><p>Una página que sigue girando aunque le pidan quietud y que depende de WebGL.</p><style>@keyframes gira { to { transform: rotate(360deg) } } .gira { width: 40px; height: 40px; background: #333; animation: gira 1s linear infinite }</style><div class="gira"></div><canvas></canvas><script>if (!document.querySelector("canvas").getContext("webgl2")) throw new Error("sin escena");</script>`);

describe.skipIf(!executablePath)("the audit of a site's motion", () => {
  let browser: Browser;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), args: ["--no-sandbox"] });
    server = createServer((request, response) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(request.url === "/inquieto" ? RESTLESS : QUIET));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await browser.close();
    server.close();
  });

  it("finds nothing on a page that stays still and draws no 3D", async () => {
    const reports = await motionPages(browser, origin, `${origin}/`);
    expect(reports).toHaveLength(2);
    expect(reports.flatMap((report) => report.problems)).toEqual([]);
    expect(reports.every((report) => report.shots.length > 0)).toBe(true);
  }, 60_000);

  it("names a heading that is on screen and never shows, and leaves alone one that does", async () => {
    const context = await browser.newContext();
    const tab = await context.newPage();
    await tab.setContent(page(`<h1>Se ve</h1><h2 style="clip-path: inset(0 0 100% 0)">Recortado entero</h2><div style="opacity: 0"><h3>Dentro de algo transparente</h3></div><h2 style="opacity: 0; transition: opacity 0.3s" id="tarda">Tarda en aparecer</h2><script>setTimeout(() => { document.getElementById("tarda").style.opacity = "1"; }, 200);</script>`));
    const problems = await unseen(tab);
    await context.close();
    expect(problems).toHaveLength(2);
    expect(problems.join(" ")).toContain("Recortado entero");
    expect(problems.join(" ")).toContain("Dentro de algo transparente");
  }, 30_000);

  it("says what keeps moving with reduced motion and what breaks without WebGL", async () => {
    const reports = await motionPages(browser, origin, `${origin}/inquieto`);
    expect(reports).toHaveLength(3);
    expect(reports[0]!.problems.join(" ")).toContain("se sigue moviendo");
    const flat = reports.find((report) => report.viewport.includes(NO_WEBGL_VIEW))!;
    expect(flat.problems.join(" ")).toContain("sin escena");
  }, 60_000);
});
