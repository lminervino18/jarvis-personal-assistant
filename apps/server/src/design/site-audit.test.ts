import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserPath } from "../studio/capture.js";
import { panelPages } from "./site-audit.js";

const page = (body: string) => `<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Panel</title></head><body>${body}</body></html>`;
const CHOOSE = page(`<form onsubmit="event.preventDefault(); fetch('/api/reset', { method: 'POST' }).then(() => { location.href = '/admin'; })"><input type="password" name="password"><input type="password" name="confirm-password"><button type="submit">Guardar</button></form>`);
const REFUSES = page(`<form onsubmit="event.preventDefault(); document.querySelector('[role=alert]').textContent = 'La contraseña es demasiado corta'"><input type="password" name="password"><button type="submit">Guardar</button></form><p role="alert"></p>`);
const SIGN_IN = page(`<form method="post" action="/api/login"><input type="email" name="email"><input type="password" name="password"><button type="submit">Entrar</button></form>`);
const HOME = page(`<h1>Panel</h1><a href="/admin/collections/obras">Obras</a><a href="/admin/collections/obras/create">Nueva</a><a href="/admin/globals/contacto">Contacto</a><a href="/">Ver el sitio</a>`);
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
    expect(reports.map((report) => report.viewport)).toEqual(["390 px · panel /admin", "390 px · panel /admin/collections/obras", "390 px · panel /admin/globals/contacto", "390 px · panel /admin/collections/obras/7", "1440 px · panel /admin", "1440 px · panel /admin/collections/obras/7"]);
    expect(reports[0]).toMatchObject({ problems: [] });
    expect(reports[0]?.shots).toHaveLength(1);
    expect(reports[1]?.problems).toEqual([expect.stringMatching(/se desborda de costado a 390 px/)]);
    expect(reports[2]).toMatchObject({ shots: [], problems: ["El panel respondió 500 en /admin/globals/contacto."] });
    expect(reports[3]?.shots).toHaveLength(3);
    expect(reports[5]?.problems).toEqual([]);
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
