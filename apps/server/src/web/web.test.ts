import { runInNewContext } from "node:vm";
import { readFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, brotliCompressSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { subtitleText, readVideoInfo } from "../downloads/video-info.js";
import { openMigratedDatabase } from "../db/database.js";
import { TransferStore } from "../transfers/transfer-store.js";
import { toolsByName } from "../tools/index.js";
import { runTool } from "../tools/runner.js";
import type { AnyToolDefinition, ToolContext } from "../tools/types.js";
import { DownloadError } from "../downloads/media-downloader.js";
import { readHtml } from "./html-reader.js";
import { JinaReader, looksPrivate, parseRendered } from "./jina-reader.js";
import { FetchError, decode, isPrivateAddress, parsePublicUrl, safeFetch, type FetchedPage } from "./safe-fetch.js";
import { PhoneActions } from "../phone/phone-actions.js";
import { marketPage } from "./market.js";
import { MarketShelf } from "./market-listings.js";
import type { Card } from "@jarvis/contracts";
import { WebReader } from "./web-reader.js";
import type { WebServices } from "../tools/web-tools.js";

const ARTICLE = `<!doctype html><html lang="es"><head><title>Receta de tortillas &amp; más</title>
<meta name="description" content="La mejor tortilla"><meta property="og:image" content="/img/hero.jpg"><meta property="og:video" content="https://cdn.example.com/v.mp4">
<link rel="canonical" href="/receta"><script type="application/ld+json">{"@type":"Recipe","name":"Tortilla","author":"Ana"}</script></head>
<body><nav>Menú Inicio</nav><main><h1>Tortilla de papas</h1><p>${"Se pelan las papas y se cortan finas. ".repeat(8)}</p><ul><li>Papas</li><li>Huevos</li></ul>
<img src="/img/a.jpg" alt="Foto A" width="600"><img src="data:image/gif;base64,AAA" width="1" height="1"><img data-src="b.jpg" srcset="b-1x.jpg 1x, b-2x.jpg 2x">
<iframe src="https://www.youtube.com/embed/abc123"></iframe><a href="/otra">Otra receta</a><a href="javascript:void(0)">x</a></main><footer>Pie</footer></body></html>`;

const awakeIphone = { device: "iphone", usedAt: () => 0, awake: async () => true } as const;

const SPA = `<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>`;

describe("readHtml", () => {
  it("reads text, metadata, structured data, links, images and videos", () => {
    const read = readHtml(ARTICLE, "https://site.example.com/receta/1");
    expect(read.title).toBe("Receta de tortillas & más");
    expect(read.description).toBe("La mejor tortilla");
    expect(read.language).toBe("es");
    expect(read.canonical).toBe("https://site.example.com/receta");
    expect(read.text).toContain("# Tortilla de papas");
    expect(read.text).toContain("- Papas");
    expect(read.text).not.toContain("Menú Inicio");
    expect(read.structuredData).toEqual([{ "@type": "Recipe", name: "Tortilla", author: "Ana" }]);
    expect(read.images.map((image) => image.url)).toEqual(["https://site.example.com/img/hero.jpg", "https://site.example.com/img/a.jpg", "https://site.example.com/receta/b-2x.jpg"]);
    expect(read.images[1]?.alt).toBe("Foto A");
    expect(read.videos).toEqual([
      { url: "https://cdn.example.com/v.mp4", kind: "video" },
      { url: "https://www.youtube.com/embed/abc123", kind: "YouTube" },
    ]);
    expect(read.links).toEqual([{ url: "https://site.example.com/otra", text: "Otra receta" }]);
    expect(read.needsRender).toBe(false);
  });

  it("turns the JSON a script page embeds into readable text and flags empty script pages", () => {
    const next = `<html><body><div id="__next"></div><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"post":{"body":"Este es el cuerpo completo de la nota que no está en el HTML","id":3}}}}</script></body></html>`;
    const read = readHtml(next, "https://a.example.com/");
    expect(read.embeddedData).toEqual([{ source: "__NEXT_DATA__", preview: "Este es el cuerpo completo de la nota que no está en el HTML" }]);
    expect(readHtml(SPA, "https://a.example.com/").needsRender).toBe(true);
    const state = `<html><body><script>window.__INITIAL_STATE__ = {"a":{"t":"Un texto largo que sale del estado inicial de la página"}};</script></body></html>`;
    expect(readHtml(state, "https://a.example.com/").embeddedData[0]?.preview).toContain("estado inicial");
  });

  it("recognizes walls by status and by what the challenge page says", () => {
    expect(readHtml("<html><title>Just a moment...</title><body>Checking your browser</body></html>", "https://a.example.com/", 403, {}).blocked).toBe("bot_protection");
    expect(readHtml("<html><body>Nope</body></html>", "https://a.example.com/", 403, {}).blocked).toBe("forbidden");
    expect(readHtml("<html><body>Please sign in to continue <input type='password'></body></html>", "https://a.example.com/").blocked).toBe("login");
    expect(readHtml("<html><body>x</body></html>", "https://a.example.com/", 429).blocked).toBe("rate_limited");
    expect(readHtml(ARTICLE, "https://a.example.com/").blocked).toBeUndefined();
  });
});

describe("addresses", () => {
  it("refuses private, loopback and internal addresses and odd links", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "192.168.0.5", "172.20.0.1", "169.254.169.254", "100.64.0.1", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "0.0.0.0"]) expect(isPrivateAddress(address), address).toBe(true);
    for (const address of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"]) expect(isPrivateAddress(address), address).toBe(false);
    for (const link of ["http://localhost/", "http://127.0.0.1/", "http://[::1]/", "http://intranet/", "http://a.internal/", "ftp://a.com/", "https://u:p@a.com/", "https://a.com:8080/", "file:///etc/passwd", "not a url"]) expect(parsePublicUrl(link), link).toBeUndefined();
    expect(parsePublicUrl("https://example.com/a?b=1")?.hostname).toBe("example.com");
  });
});

describe("safeFetch", () => {
  it("never connects to a host that resolves to a private address", async () => {
    await expect(safeFetch("https://evil.example.com/", { timeoutMs: 2000, maxBytes: 1000, resolve: async () => ["10.0.0.5"] })).rejects.toMatchObject({ reason: "private_address" });
    await expect(safeFetch("https://evil.example.com/", { timeoutMs: 2000, maxBytes: 1000, resolve: async () => ["8.8.8.8", "127.0.0.1"] })).rejects.toMatchObject({ reason: "private_address" });
    await expect(safeFetch("https://gone.example.com/", { timeoutMs: 2000, maxBytes: 1000, resolve: async () => Promise.reject(new Error("ENOTFOUND")) })).rejects.toMatchObject({ reason: "offline" });
    await expect(safeFetch("http://127.0.0.1/", { timeoutMs: 2000, maxBytes: 1000 })).rejects.toBeInstanceOf(FetchError);
    await expect(safeFetch("http://example.com:8080/", { timeoutMs: 2000, maxBytes: 1000 })).rejects.toMatchObject({ reason: "invalid_url" });
  });
});

function page(overrides: Partial<FetchedPage> & { html?: string }): FetchedPage {
  return { url: "https://site.example.com/x", status: 200, contentType: "text/html; charset=utf-8", headers: {}, body: Buffer.from(overrides.html ?? ARTICLE), truncated: false, ...overrides };
}

describe("WebReader", () => {
  it("reads a normal page directly and never calls the browser layer", async () => {
    let renders = 0;
    const reader = new WebReader({ fetchPage: async () => page({}), jina: { render: async () => (renders++, { text: "x", images: [] }) } });
    const result = await reader.read("https://site.example.com/x");
    expect(result).toMatchObject({ kind: "page", via: "direct", title: "Receta de tortillas & más" });
    expect(renders).toBe(0);
  });

  it("uses Jina when the page is empty without JavaScript, keeping the metadata it already had", async () => {
    const reader = new WebReader({
      fetchPage: async () => page({ html: SPA.replace("<title>App</title>", `<title>App</title><meta property="og:image" content="https://i.example.com/p.png">`) }),
      jina: { render: async () => ({ title: "La App", text: "Contenido real de la aplicación. ".repeat(20), images: [{ url: "https://i.example.com/q.png" }] }) },
    });
    const result = await reader.read("https://site.example.com/spa");
    expect(result).toMatchObject({ kind: "page", via: "render", title: "La App" });
    expect((result as { text: string }).text).toContain("Contenido real");
    expect((result as { images: { url: string }[] }).images.map((image) => image.url)).toEqual(["https://i.example.com/p.png", "https://i.example.com/q.png"]);
  });

  it("tries Jina on a bot wall and says so when both are blocked; a login wall is not sent to Jina", async () => {
    let renders = 0;
    const challenge = page({ status: 403, html: "<html><title>Just a moment...</title><body>Checking your browser</body></html>" });
    const jina = { render: async () => (renders++, { text: "Just a moment", images: [], blocked: "bot_protection" as const }) };
    expect(await new WebReader({ fetchPage: async () => challenge, jina }).read("https://a.example.com/")).toMatchObject({ kind: "blocked", reason: "bot_protection", rendered: true });
    expect(renders).toBe(1);
    const login = page({ html: "<html><body>Please sign in to continue <input type='password'></body></html>" });
    expect(await new WebReader({ fetchPage: async () => login, jina }).read("https://a.example.com/l")).toMatchObject({ kind: "blocked", reason: "login", rendered: false });
    expect(renders).toBe(1);
  });

  it("returns the thin direct page with the reason when Jina is rate limited", async () => {
    const { RenderError } = await import("./jina-reader.js");
    const reader = new WebReader({ fetchPage: async () => page({ html: SPA }), jina: { render: async () => Promise.reject(new RenderError("rate_limited")) } });
    expect(await reader.read("https://a.example.com/s")).toMatchObject({ kind: "page", via: "direct", incomplete: "rate_limited" });
  });

  it("falls back to Jina when the direct fetch times out, but never for a private address", async () => {
    const rendered = { text: "Texto de la página que llegó por el navegador externo. ".repeat(10), images: [] };
    const slow = new WebReader({ fetchPage: async () => Promise.reject(new FetchError("timeout")), jina: { render: async () => rendered } });
    expect(await slow.read("https://a.example.com/t")).toMatchObject({ kind: "page", via: "render" });
    let renders = 0;
    const internal = new WebReader({ fetchPage: async () => Promise.reject(new FetchError("private_address")), jina: { render: async () => (renders++, rendered) } });
    await expect(internal.read("https://a.example.com/p")).rejects.toMatchObject({ reason: "private_address" });
    expect(renders).toBe(0);
  });

  it("returns plain text, reports files and caches repeated reads", async () => {
    let fetches = 0;
    const reader = new WebReader({ fetchPage: async (url) => (fetches++, url.endsWith("json") ? page({ contentType: "application/json", html: '{"a":1}' }) : page({ contentType: "application/pdf", html: "%PDF" })), jina: { render: async () => ({ text: "", images: [] }) } });
    expect(await reader.read("https://a.example.com/d.json")).toMatchObject({ kind: "text", text: '{"a":1}' });
    expect(await reader.read("https://a.example.com/d.pdf")).toMatchObject({ kind: "file", contentType: "application/pdf" });
    await reader.read("https://a.example.com/d.json");
    expect(fetches).toBe(2);
  });
});

describe("Jina Reader", () => {
  it("parses the markdown reply and finds images", () => {
    const parsed = parseRendered("Title: Hola\nURL Source: https://a.com\n\nMarkdown Content:\n# Hola\n\n![foto](https://a.com/f.jpg) texto", 200);
    expect(parsed).toMatchObject({ title: "Hola", images: [{ url: "https://a.com/f.jpg", alt: "foto" }] });
    expect(parsed.text).toContain("# Hola");
    expect(parseRendered("Title: X\nWarning: Target URL returned error 403: Forbidden\n\nMarkdown Content:\nForbidden", 200).blocked).toBe("forbidden");
  });

  it("keeps to about 20 requests a minute and never sends links that carry secrets", async () => {
    let now = 0;
    let calls = 0;
    const jina = new JinaReader(async () => (calls++, page({ body: Buffer.from("Markdown Content:\nok") })), () => now);
    for (let index = 0; index < 18; index++) await jina.render(`https://a.example.com/${index}`);
    await expect(jina.render("https://a.example.com/x")).rejects.toMatchObject({ reason: "rate_limited" });
    now = 61_000;
    await jina.render("https://a.example.com/y");
    expect(calls).toBe(19);
    await expect(jina.render("https://a.example.com/z?token=abc")).rejects.toMatchObject({ reason: "private_link" });
    expect(looksPrivate("https://a.example.com/z?page=2")).toBe(false);
    expect(calls).toBe(19);
  });
});

describe("video info", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  it("turns rolling automatic captions into plain text", () => {
    const vtt = "WEBVTT\nKind: captions\n\n00:00:00.000 --> 00:00:02.000\nhola a todos\n\n00:00:02.000 --> 00:00:04.000\nhola a todos\nbienvenidos <c>al canal</c>\n\n00:00:04.000 --> 00:00:06.000\nbienvenidos al canal\ntoday &amp; ever\n";
    expect(subtitleText(vtt)).toBe("hola a todos\nbienvenidos al canal\ntoday & ever");
  });

  it("reads the printed facts and picks the requested subtitle language", () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-vinfo-"));
    dirs.push(dir);
    writeFileSync(join(dir, "video.en.vtt"), "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nhello\n");
    writeFileSync(join(dir, "video.es.vtt"), "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nhola\n");
    const printed = `[info] ${JSON.stringify({ title: "Mi video", description: "desc", channel: "Canal", duration: 61, upload_date: "20261201", view_count: 9, is_live: false, language: "en" })}`;
    expect(readVideoInfo(printed, dir, "es")).toMatchObject({ title: "Mi video", uploadDate: "2026-12-01", subtitleLanguage: "es", subtitles: "hola", subtitleLanguages: expect.arrayContaining(["en", "es"]) });
    expect(readVideoInfo(printed, dir, undefined)).toMatchObject({ subtitleLanguage: "en", subtitles: "hello" });
    expect(readVideoInfo("garbage", dir, undefined)).toBeUndefined();
  });
});

describe("web tools", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

  function setup(web: Partial<WebServices> = {}) {
    const db = openMigratedDatabase(":memory:");
    const dir = mkdtempSync(join(tmpdir(), "jarvis-web-tool-"));
    dirs.push(dir);
    mkdirSync(join(dir, "files"));
    db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', ?, ?)").run("2026-12-14T12:00:00Z", "2026-12-14T12:00:00Z");
    const store = new TransferStore(db);
    const full: WebServices = {
      reader: new WebReader({ fetchPage: async () => page({}), jina: { render: async () => ({ text: "", images: [] }) } }),
      fetchFile: async (url) => (url.endsWith("page") ? page({ url, contentType: "text/html", html: "<html>hola</html>" }) : url.endsWith("403") ? page({ url, status: 403, contentType: "text/html" }) : page({ url, contentType: "image/png", body: PNG })),
      market: new MarketShelf(),
      ...web,
    };
    const cards: Card[] = [];
    const ctx: ToolContext = {
      services: { db, timezone: "America/Argentina/Buenos_Aires", backupRetentionDays: 30, statusSources: [], web: full, transfers: { store, dir: join(dir, "files"), publicOrigin: "https://x.example.com" } },
      conversationId: "c1",
      turnId: "t1",
      now: () => new Date("2026-12-14T12:00:00Z"),
      security: { tainted: false, taintSources: new Set(), authorizeWrite: async () => true },
      emitCard: (card) => cards.push(card),
      emitPlayerCommand: () => {},
    };
    const call = (name: string, input: object) => runTool(ctx, toolsByName.get(name as never) as AnyToolDefinition, input);
    return { call, store, ctx, cards };
  }

  const market = (name: string) => readFileSync(new URL(`../../fixtures/synthetic/market/${name}`, import.meta.url), "utf8");
  const SEARCH = "https://listado.mercadolibre.com.ar/auriculares";
  const UNO = "https://www.mercadolibre.com.ar/p/MLA90000001?pdp_filters=item_id%3AMLA1000000001";
  const DOS = "https://articulo.mercadolibre.com.ar/MLA-1000000002-auriculares-sinteticos-dos-_JM";
  const CUATRO = "https://articulo.mercadolibre.com.ar/MLA-1000000004-auriculares-sinteticos-cuatro-_JM";
  const CINCO = "https://articulo.mercadolibre.com.ar/MLA-1000000005-auriculares-sinteticos-cinco-_JM";

  function marketSite(pages: Record<string, string>, fetched: string[] = []): WebServices["fetchFile"] {
    return async (url) => {
      fetched.push(url);
      return page({ url, html: pages[url] ?? ARTICLE });
    };
  }

  function phoneExtract(): string {
    const swift = readFileSync(new URL("../../../ios/ios/App/App/MarketBrowser.swift", import.meta.url), "utf8");
    const script = swift.split('private static let extract = #"""')[1]?.split('"""#')[0];
    if (!script) throw new Error("missing extraction script");
    return script;
  }

  function node(text: string, nodes: Record<string, unknown> = {}, attributes: Record<string, string> = {}) {
    return {
      innerText: text,
      href: attributes.href,
      value: attributes.value,
      getAttribute: (name: string) => attributes[name] ?? null,
      querySelector: (selector: string) => Object.entries(nodes).find(([key]) => selector.split(", ").includes(key))?.[1] ?? null,
    };
  }

  function chunks(text: string, prefix: string): Record<string, string> {
    return Object.fromEntries(Array.from({ length: Math.ceil(text.length / 500) }, (_, index) => [`${prefix}${index}`, text.slice(index * 500, index * 500 + 500)]));
  }

  it("limits phone navigation to clean Argentine product and listing links", () => {
    expect(marketPage(new URL("https://www.mercadolibre.com.ar/producto/p/MLA123456?tracking=1#x"), {})).toBe("https://www.mercadolibre.com.ar/p/MLA123456");
    for (const url of ["https://www.mercadolibre.com.ar/account", "https://listado.mercadolibre.com.ar.evil.example/test", "https://www.mercadolibre.com.ar:8080/p/MLA123456", "http://listado.mercadolibre.com.ar/test"]) {
      expect(marketPage(new URL(url), {})).toBeUndefined();
    }
  });

  it("retains seller, variation and pagination without routing unsupported market links to the generic reader", async () => {
    const base = "https://www.mercadolibre.com.ar/p/MLA123456";
    const article = "https://articulo.mercadolibre.com.ar/MLA-123456-camara-_JM";
    expect(marketPage(new URL(base + "?variation=6789#position=4&wid=MLA987654"), {})).toBe(base + "?pdp_filters=item_id%3AMLA987654&variation=6789");
    expect(marketPage(new URL(base + "?pdp_filters=item_id:MLA987654|item_id:MLA987654#is_advertising=true&searchVariation=MLA53189752"), {})).toBe(base + "?pdp_filters=item_id%3AMLA987654");
    expect(marketPage(new URL(article + "?variation=123"), {})).toBe(article + "?variation=123");
    expect(marketPage(new URL(base + "?pdp_filters=item_id:MLA123456#wid=MLA987654"), {})).toBeUndefined();
    expect(marketPage(new URL(base + "?pdp_filters=item_id:MLA123456|item_id:MLA987654"), {})).toBeUndefined();
    const next = "https://listado.mercadolibre.com.ar/camara_Desde_51";
    const fetched: string[] = [];
    const { call } = setup({ fetchFile: marketSite({}, fetched), reader: { read: async () => { throw new Error("market pages never go to the generic reader"); } } });
    expect(await call("web_read", { url: next, render: true })).toMatchObject({ ok: true });
    for (const url of [base + "?variation=abc", next + "_Otro", article + "#wid=MLA654321"]) {
      expect(await call("web_read", { url, render: true })).toMatchObject({ ok: false });
    }
    expect(fetched).toEqual([next]);
  });

  it("reads each card of a search on the iPhone with its own link, price, image and what it says", () => {
    const script = phoneExtract();
    const swift = readFileSync(new URL("../../../ios/ios/App/App/MarketBrowser.swift", import.meta.url), "utf8");
    const advance = swift.split('private static let advance = #"""')[1]?.split('"""#')[0];
    if (!advance) throw new Error("missing scroll script");
    expect(runInNewContext(advance, { scrollY: 900, innerHeight: 800, window: { scrollBy: () => undefined } })).toBe(false);
    const rows = Array.from({ length: 23 }, (_, index) => ({
      ...node(`Producto ${index}\nPor Tienda\nEnvío gratis${index === 22 ? "\nPublicación pausada" : ""}`, {
        "a.poly-component__title": node(`Producto ${index}`, {}, { href: "https://www.mercadolibre.com.ar/test/p/MLA123456?pdp_filters=item_id%3AMLA123456789&variation=345&tracking=discard#wid=MLA123456789" }),
        ".poly-component__title": node(`Producto ${index}`),
        ".poly-price__current .andes-money-amount": node("$ 150.000", { ".andes-money-amount__fraction": node("150.000"), ".andes-money-amount__currency-symbol": node("$") }),
        img: node("", {}, { "data-src": "https://http2.mlstatic.com/D_Q_NP_1.webp" }),
        ".poly-component__seller": node("Por Tienda"),
      }),
      parentElement: { closest: () => null },
      getBoundingClientRect: () => ({ bottom: (index - 19) * 50 }),
    }));
    const result = JSON.parse(runInNewContext(script, { URL, URLSearchParams, location: { hostname: "listado.mercadolibre.com.ar" }, document: { querySelector: () => null, querySelectorAll: () => rows } }) as string);
    expect(result.page).toBe("listing");
    expect(result.items.map((item: { title: string }) => item.title)).toEqual(["Producto 20", "Producto 21", "Producto 22"]);
    expect(result.items[0]).toEqual({
      url: "https://www.mercadolibre.com.ar/p/MLA123456?pdp_filters=item_id%3AMLA123456789&variation=345",
      title: "Producto 20",
      price: "150.000",
      currency: "$",
      image: "https://http2.mlstatic.com/D_Q_NP_1.webp",
      seller: "Por Tienda",
      shipping: "Envío gratis",
    });
    expect(result.items[2].status).toBe("Publicación pausada");
    expect(result.text).not.toContain("tracking");
    expect(marketPage(new URL(result.items[0].url), {})).toBe(result.items[0].url);
  });

  it("waits for price and installments on a publication, but not on a paused one", () => {
    const script = phoneExtract();
    const nodes: Record<string, ReturnType<typeof node>> = { "h1.ui-pdp-title": node("Producto") };
    const snapshot = (code: string, href = "https://www.mercadolibre.com.ar/p/MLA123456") =>
      runInNewContext(code, {
        URL, URLSearchParams,
        location: { hostname: "www.mercadolibre.com.ar", href, origin: "https://www.mercadolibre.com.ar", pathname: "/p/MLA123456" },
        document: {
          querySelector: (key: string) => Object.entries(nodes).find(([name]) => key.split(", ").includes(name))?.[1] ?? null,
          querySelectorAll: (key: string) => (key.startsWith(".ui-pdp-price") ? [nodes[".ui-pdp-price"], nodes[".ui-pdp-promotions"]].filter(Boolean) : key === ".ui-pdp-variations__label" ? [node("Color: Negro")] : []),
        },
      }) as string;
    expect(snapshot(script)).toBe("");
    nodes[".ui-pdp-price"] = node("$ 150");
    expect(snapshot(script)).toBe("");
    expect(JSON.parse(snapshot(script.replace("const finalPass = false", "const finalPass = true"))).text).toContain("$ 150");
    nodes[".ui-pdp-promotions"] = node("3 cuotas sin interés");
    nodes[".ui-pdp-price__second-line .andes-money-amount"] = node("$ 150", { ".andes-money-amount__fraction": node("150"), ".andes-money-amount__currency-symbol": node("$") });
    nodes['input[name="item_id"]'] = node("", {}, { value: "MLA123456789" });
    const ready = JSON.parse(snapshot(script, "https://www.mercadolibre.com.ar/p/MLA123456#tracking"));
    expect(ready).toMatchObject({ page: "product", item: { url: "https://www.mercadolibre.com.ar/p/MLA123456", title: "Producto", price: "150", currency: "$", installments: "3 cuotas sin interés", variant: { Color: "Negro" }, itemId: "MLA123456789" } });
    expect(ready.text).toBe("Producto\n$ 150\n3 cuotas sin interés");
    const paused: Record<string, ReturnType<typeof node>> = { "h1.ui-pdp-title": node("Producto"), ".ui-pdp-message": node("Publicación pausada") };
    Object.keys(nodes).forEach((key) => delete nodes[key]);
    Object.assign(nodes, paused);
    expect(JSON.parse(snapshot(script)).item.status).toBe("Publicación pausada");
  });

  it("does not trust a redirect to another product, on the server or on the phone", async () => {
    const input = { url: "https://www.mercadolibre.com.ar/p/MLA123456", render: true };
    const { call, ctx } = setup({ fetchFile: async (url) => page({ url: url.replace("123456", "123457"), html: market("product.html") }) });
    expect(await call("web_read", input)).toMatchObject({ ok: false, error: { message: expect.stringContaining("cambió la oferta") } });
    const phone = new PhoneActions(ctx.services.db);
    ctx.services.phone = phone;
    phone.attach({ ...awakeIphone, kinds: new Set(["market_read"]), send(action) {
      phone.settle(action.id, { ok: true, result: { page: "https://www.mercadolibre.com.ar/p/MLA123457", part0: "otro" } });
    } });
    expect(await call("web_read", input)).toMatchObject({ ok: false });
  });

  it("says to connect Mercado Libre on a login wall and keeps unrelated login errors generic", async () => {
    const wall = setup({ fetchFile: async (url) => page({ url, html: "<html><body><h1>¡Hola! Para continuar, ingresá a tu cuenta</h1></body></html>" }) });
    expect(JSON.stringify(await wall.call("web_read", { url: "https://www.mercadolibre.com.ar/p/MLA123456" }))).toContain("Configuración › Conexiones › Mercado Libre");
    const other = setup({ reader: { read: async (url) => ({ url, kind: "blocked", status: 401, reason: "login", rendered: false }) } });
    expect(JSON.stringify(await other.call("web_read", { url: "https://shop.example.com/product" }))).not.toContain("Mercado Libre");
  });

  it("uses one live phone, with no stored action or untrusted extra fields", async () => {
    const { call, ctx } = setup();
    const phone = new PhoneActions(ctx.services.db);
    ctx.services.phone = phone;
    let sends = 0;
    phone.attach({ ...awakeIphone, kinds: new Set(["market_read"]), send(action) {
      sends++;
      expect(action.payload).toEqual({ url: "https://listado.mercadolibre.com.ar/camara-4k_OrderId_PRICE_PriceRange_0-300000", scroll: 2 });
      phone.settle(action.id, { ok: true, result: { page: action.payload.url as string, part0: "Foto", part1: " 4k", extra: "ignored" } });
    } });
    phone.attach({ ...awakeIphone, kinds: new Set(["market_read"]), send() { sends++; } });
    const result = await call("web_read", { url: "https://listado.mercadolibre.com.ar/", mercadoLibre: "Cámara 4K", maxPesos: 300000, cheapestFirst: true, scroll: 2 });
    expect(result).toMatchObject({ ok: true, items: [{ via: "iphone", part: "Foto 4k" }] });
    expect(JSON.stringify(result)).not.toContain("ignored");
    expect(result.ok && result.note).toContain("nada de esto está verificado");
    expect(ctx.security.tainted).toBe(true);
    expect(sends).toBe(1);
    expect(ctx.services.db.prepare("SELECT * FROM phone_actions").all()).toEqual([]);
  });

  it("reads a search into separate publications, checks the first ones on their pages and leaves out the paused", async () => {
    const fetched: string[] = [];
    const { call } = setup({ fetchFile: marketSite({ [SEARCH]: market("search.html"), [UNO]: market("product.html"), [CUATRO]: market("paused.html") }, fetched) });
    const result = await call("web_read", { url: SEARCH });
    expect(fetched).toEqual([SEARCH, UNO, DOS, CUATRO]);
    expect(result).toMatchObject({ ok: true, items: [{ url: SEARCH, via: "server", checkedAt: "2026-12-14T09:00:00-03:00" }] });
    const listings = result.ok ? (result.items[0] as { listings: { url: string; verified: boolean; price?: number; seen?: string }[] }).listings : [];
    expect(listings.map((listing) => listing.url)).toEqual([UNO, DOS, CINCO]);
    expect(listings[0]).toMatchObject({ verified: true, price: 37999, availability: "available", variant: "Color: Negro" });
    expect(listings[1]).toMatchObject({ verified: false, seen: "según el listado", condition: "used" });
    expect(JSON.stringify(listings)).not.toContain("mlstatic");
    const note = result.ok ? result.note ?? "" : "";
    expect(note).toContain("Saqué 2 pausadas, finalizadas o sin stock, 1 repetidas");
    expect(note).toContain("show_products");
  });

  it("says Mercado Libre's verification wall is a block, not a changed offer, and stops opening publications", async () => {
    const wall = (url: string) => `https://www.mercadolibre.com.ar/gz/account-verification?go=${encodeURIComponent(url)}&tid=x`;
    const fetched: string[] = [];
    const { call } = setup({ fetchFile: async (url) => {
      fetched.push(url);
      return url === SEARCH ? page({ url, html: market("search.html") }) : page({ url: wall(url), html: "<html><body>Verificá tu cuenta</body></html>" });
    } });
    const result = await call("web_read", { url: SEARCH });
    expect(fetched).toEqual([SEARCH, UNO]);
    const listings = result.ok ? (result.items[0] as { listings: { verified: boolean; seen?: string }[] }).listings : [];
    expect(listings.every((listing) => !listing.verified && listing.seen === "según el listado")).toBe(true);
    const blocked = await call("web_read", { url: UNO });
    expect(blocked).toMatchObject({ ok: false, error: { message: expect.stringContaining("anti-bots") } });
    expect(JSON.stringify(blocked)).not.toContain("cambió la oferta");
    expect(JSON.stringify(blocked)).toContain("iPhone");
  });

  it("filters a search by budget and condition the owner asked for", async () => {
    const { call } = setup({ fetchFile: marketSite({ "https://listado.mercadolibre.com.ar/auriculares_PriceRange_0-30000": market("search.html") }) });
    const result = await call("web_read", { url: "https://listado.mercadolibre.com.ar/", mercadoLibre: "auriculares", maxPesos: 30000, condition: "used" });
    const listings = result.ok ? (result.items[0] as { listings: { url: string }[] }).listings : [];
    expect(listings.map((listing) => listing.url)).toEqual([DOS]);
  });

  it("compares publications it read in a card, and refuses unread, paused and catalog ones", async () => {
    const catalog = "https://www.mercadolibre.com.ar/p/MLA90000009";
    const { call, cards } = setup({ fetchFile: marketSite({ [SEARCH]: market("search.html"), [UNO]: market("product.html"), [CUATRO]: market("paused.html"), [catalog]: market("paused.html").replace("Publicación pausada", "") }) });
    await call("web_read", { url: SEARCH });
    const shown = await call("show_products", { title: "Auriculares", items: [{ url: UNO, reason: "El más barato nuevo" }, { url: DOS }] });
    expect(shown).toMatchObject({ ok: true, items: [{ shown: "product", options: 2, unverified: 1 }] });
    expect(cards.at(-1)).toEqual({
      kind: "product",
      source: "mercadolibre",
      title: "Auriculares",
      options: [
        {
          title: "Auriculares Sintéticos Uno Bluetooth Negro",
          url: UNO,
          image: "https://http2.mlstatic.com/D_NQ_NP_900001-MLA0000000001_012026-O.webp",
          price: 37999,
          currency: "ARS",
          condition: "new",
          variant: "Color: Negro",
          seller: "TIENDA FICTICIA",
          shipping: "Envío gratis",
          installments: "Mismo precio en 6 cuotas de $ 6.333",
          verified: true,
          checkedAt: "2026-12-14T12:00:00.000Z",
          reason: "El más barato nuevo",
        },
        expect.objectContaining({ url: DOS, verified: false, condition: "used", image: "https://http2.mlstatic.com/D_Q_NP_900002-MLA0000000002_012026-E.webp" }),
      ],
    });
    expect(await call("show_products", { items: [{ url: "https://articulo.mercadolibre.com.ar/MLA-1000000003-auriculares-sinteticos-tres-_JM" }] })).toMatchObject({ ok: false, error: { message: expect.stringContaining("No leí") } });
    await call("web_read", { url: CUATRO });
    expect(await call("show_products", { items: [{ url: CUATRO }] })).toMatchObject({ ok: false, error: { message: expect.stringContaining("no está disponible") } });
    await call("web_read", { url: catalog });
    expect(await call("show_products", { items: [{ url: catalog }] })).toMatchObject({ ok: false, error: { message: expect.stringContaining("catálogo") } });
  });

  it("reads a search and its publications on the iPhone when the app sends what it found", async () => {
    const { call, ctx } = setup({ fetchFile: async () => { throw new Error("the iPhone reads it"); } });
    const phone = new PhoneActions(ctx.services.db);
    ctx.services.phone = phone;
    const listing = JSON.stringify({ page: "listing", items: [{ url: DOS, title: "Auriculares Dos", price: "12.000", currency: "$", status: "Publicación pausada" }, { url: UNO, title: "Auriculares Uno", price: "38.999", currency: "$" }] });
    const product = JSON.stringify({ page: "product", item: { url: UNO, title: "Auriculares Uno", price: "37.999", currency: "$", installments: "6 cuotas sin interés", status: "Stock disponible" } });
    phone.attach({ ...awakeIphone, kinds: new Set(["market_read"]), send(action) {
      const answer = action.payload.url === SEARCH ? listing : product;
      phone.settle(action.id, { ok: true, result: { page: String(action.payload.url), ...chunks("texto", "part"), ...chunks(answer, "json") } });
    } });
    const result = await call("web_read", { url: SEARCH });
    expect(result).toMatchObject({ ok: true, items: [{ via: "iphone", listings: [{ url: UNO, price: 37999, verified: true, installments: "6 cuotas sin interés" }] }] });
    expect(result.ok && result.note).toContain("Saqué 1 pausadas");
  });

  it("reads public listings fresh without a phone and refuses misplaced filters", async () => {
    const fetched: string[] = [];
    const { call } = setup({ fetchFile: marketSite({}, fetched) });
    for (let i = 0; i < 2; i++) expect(await call("web_read", { url: "https://listado.mercadolibre.com.ar/camara" })).toMatchObject({ ok: true });
    expect(fetched).toHaveLength(2);
    expect(await call("web_read", { url: "https://other.example.com/", mercadoLibre: "abc" })).toMatchObject({ ok: false });
    expect(await call("web_read", { url: "https://other.example.com/", condition: "used" })).toMatchObject({ ok: false });
  });

  it("web_read returns the page with notes for images and a note that it is third-party content", async () => {
    const { call } = setup();
    const result = await call("web_read", { url: "https://site.example.com/x" });
    expect(result).toMatchObject({ ok: true, items: [{ title: "Receta de tortillas & más", via: "direct", truncated: false }] });
    expect((result as { note: string }).note).toContain("web_images");
  });

  it("web_read pages long text with offset and refuses private links", async () => {
    const long = `<html><body><main><p>${"palabra ".repeat(1000)}</p></main></body></html>`;
    const { call } = setup({ reader: new WebReader({ fetchPage: async () => page({ html: long }) }) });
    const first = (await call("web_read", { url: "https://site.example.com/l", maxChars: 500 })) as { items: { truncated: boolean; nextOffset: number; text: string }[] };
    expect(first.items[0]).toMatchObject({ truncated: true, nextOffset: 500 });
    const second = (await call("web_read", { url: "https://site.example.com/l", maxChars: 500, offset: 500 })) as { items: { text: string }[] };
    expect(second.items[0]?.text.length).toBe(500);
    expect(await call("web_read", { url: "http://169.254.169.254/latest/meta-data" })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  it("web_read says clearly when a site blocks the access", async () => {
    const wall = page({ status: 403, html: "<html><title>Attention Required! | Cloudflare</title><body>Please enable cookies.</body></html>" });
    const { call } = setup({ reader: new WebReader({ fetchPage: async () => wall, jina: { render: async () => ({ text: "", images: [], blocked: "bot_protection" }) } }) });
    const result = await call("web_read", { url: "https://shop.example.com/p" });
    expect(result).toMatchObject({ ok: false, error: { code: "upstream_error" } });
    const message = (result as { error: { message: string } }).error.message;
    expect(message).toContain("shop.example.com");
    expect(message).toContain("anti-bots");
    expect(message).toContain("navegador externo");
  });

  it("web_images shows images without saving anything and reports each failure", async () => {
    const { call, store, ctx } = setup();
    const result = (await call("web_images", { urls: ["https://i.example.com/a.png", "https://i.example.com/403", "https://i.example.com/page", "ftp://x.com/y.png"] })) as { items: Record<string, unknown>[] };
    expect(result.items[0]).toMatchObject({ mediaType: "image/png", name: "a.png", images: [{ mediaType: "image/png" }] });
    expect(result.items[1]).toMatchObject({ error: expect.stringContaining("403") });
    expect(result.items[2]).toMatchObject({ error: expect.stringContaining("web_read") });
    expect(result.items[3]).toMatchObject({ error: expect.stringContaining("no válido") });
    expect(store.list(ctx.now())).toHaveLength(0);
  });

  it("web_images_save leaves the originals in Archivos, even after reading a third-party page", async () => {
    const { call, store, ctx } = setup();
    const saved = (await call("web_images_save", { urls: ["https://i.example.com/b%zz.png", "https://i.example.com/403"] })) as { items: Record<string, unknown>[] };
    expect(saved.items[0]).toMatchObject({ transferId: expect.any(String) });
    expect(saved.items[1]).toMatchObject({ error: expect.stringContaining("403") });
    expect(store.list(ctx.now()).map((item) => [item.name, item.creation, item.sender])).toEqual([["imagen.png", false, "i.example.com"]]);
    ctx.security.tainted = true;
    expect(await call("web_images_save", { urls: ["https://i.example.com/c.png"] })).toMatchObject({ ok: true });
    expect(store.list(ctx.now())).toHaveLength(2);
  });

  it("web_video reads YouTube and Beelup cameras, refuses other sites and explains failures", async () => {
    const info = { title: "Charla", subtitles: "uno dos tres", subtitleLanguage: "es", subtitleLanguages: ["es"], live: false };
    const { call } = setup({
      videoInfo: async (url) => (url.includes("private") ? Promise.reject(new DownloadError("login")) : info),
      beelup: {
        cameras: async () => ({
          title: "Cancha Norte / Sábado 16:00",
          cameras: [
            { number: 1, id: "izq", label: "Cam 1", playlist: "#EXTM3U", seconds: 3300 },
            { number: 2, id: "der", label: "Cam 2", playlist: "#EXTM3U", seconds: 3302 },
          ],
        }),
      },
    });
    const ok = await call("web_video", { url: "https://www.youtube.com/watch?v=abc" });
    expect(ok).toMatchObject({ ok: true, items: [{ title: "Charla", subtitles: "uno dos tres", subtitleLanguage: "es" }] });
    const beelup = await call("web_video", { url: "https://beelup.com/player.php?id=38073765" });
    expect(beelup).toMatchObject({
      ok: true,
      items: [
        {
          site: "Beelup",
          title: "Cancha Norte / Sábado 16:00",
          cameras: [
            { number: 1, id: "izq", label: "Cam 1", duration: "55:00" },
            { number: 2, id: "der", label: "Cam 2", duration: "55:02" },
          ],
        },
      ],
    });
    expect(await call("web_video", { url: "https://vimeo.com/123" })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await call("web_video", { url: "https://www.youtube.com/watch?v=private" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("sesión") } });
  });

  it("marks everything it reads as untrusted so later changes wait for the owner", async () => {
    const { toolNames, untrustedContentTools } = await import("@jarvis/contracts");
    for (const name of ["web_read", "web_images", "web_video"] as const) {
      expect(toolNames).toContain(name);
      expect(untrustedContentTools.has(name)).toBe(true);
    }
  });
});

describe("hardening", () => {
  it("holds back links that may carry something personal from Jina", () => {
    for (const link of [
      "https://a.example.com/reset/abc123",
      "https://a.example.com/s/Zk3d9Xq0Lm2Nv8Bt7Yw1",
      "https://a.example.com/x?u=a1b2c3d4e5f6",
      "https://a.example.com/x?session=1",
      "https://a.example.com/invite/team",
      "https://a.example.com/x?ref=Zk3d9Xq0Lm2Nv8Bt7Yw1",
    ])
      expect(looksPrivate(link), link).toBe(true);
    for (const link of [
      "https://a.example.com/",
      "https://a.example.com/2026/12/14/messi-vs-getafe-el-ultimo-beso-123456",
      "https://a.example.com/author/ana?page=2",
      "https://shop.example.com/search?q=zapatillas&page=3",
    ])
      expect(looksPrivate(link), link).toBe(false);
  });

  it("refuses a private link in the reader itself, even when asked to render", async () => {
    let renders = 0;
    const reader = new WebReader({ fetchPage: async () => page({}), jina: { render: async () => (renders++, { text: "", images: [] }) } });
    await expect(reader.read("http://127.0.0.1/admin", { render: true })).rejects.toMatchObject({ reason: "invalid_url" });
    await expect(reader.read("http://169.254.169.254/", {})).rejects.toMatchObject({ reason: "invalid_url" });
    expect(renders).toBe(0);
  });

  it("reads a page full of unclosed tags in linear time", () => {
    const hostile = `<html><head><title>x</title></head><body>${"<a href='/x'>".repeat(150_000)}${"<script>".repeat(100_000)}${"<!-- ".repeat(100_000)}${"<meta ".repeat(100_000)}${"<main>".repeat(50_000)}</body></html>`;
    const started = Date.now();
    const read = readHtml(hostile, "https://a.example.com/");
    expect(read.title).toBe("x");
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("does not let a short legitimate page mentioning captcha count as a wall, nor a first article hide the rest", () => {
    const long = "palabra ".repeat(100);
    expect(readHtml(`<html><body><p>Cómo resolver un captcha en tu celular. ${long}</p></body></html>`, "https://a.example.com/").blocked).toBeUndefined();
    const listing = `<html><body>${[1, 2, 3].map((n) => `<article><h2>Nota ${n}</h2><p>${long}</p></article>`).join("")}</body></html>`;
    const text = readHtml(listing, "https://a.example.com/").text;
    expect(text).toContain("Nota 1");
    expect(text).toContain("Nota 3");
  });
});

describe("more hardening", () => {
  it("keeps a link whole when it holds elements that start like its closer, and survives scripts that mention comments", () => {
    const html = `<html><body><main><a href="/x"><article>Titular <abbr>ABC</abbr></article></a><script>document.write("<!--")</script><p>${"texto del cuerpo ".repeat(20)}</p></main></body></html>`;
    const read = readHtml(html, "https://a.example.com/");
    expect(read.links).toEqual([{ url: "https://a.example.com/x", text: "Titular ABC" }]);
    expect(read.text).toContain("texto del cuerpo");
  });

  it("decodes stacked and cut-short encodings, and refuses a bomb", async () => {
    const text = Buffer.from("hola ".repeat(5000));
    const gz = gzipSync(text);
    expect((await decode(gz, "gzip", 1_000_000)).length).toBe(text.length);
    expect((await decode(brotliCompressSync(gz), "gzip, br", 1_000_000)).length).toBe(text.length);
    const cut = await decode(gz.subarray(0, gz.length - 12), "gzip", 1_000_000);
    expect(cut.toString().startsWith("hola hola")).toBe(true);
    await expect(decode(gzipSync(Buffer.alloc(2_000_000)), "gzip", 100_000)).rejects.toMatchObject({ reason: "too_big" });
    await expect(decode(text, "compress", 1000)).rejects.toMatchObject({ reason: "failed" });
  });
});
