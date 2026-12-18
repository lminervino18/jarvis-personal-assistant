import { LinkPreview } from "@jarvis/contracts";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { LinkPreviews, previewMeta, type PageFetcher } from "./link-preview.js";
import { registerLinkPreviewRoutes } from "./link-preview-routes.js";
import { FetchError, safeFetch, type FetchedPage } from "./safe-fetch.js";

const ARTICLE = `<!doctype html><html><head><title>Título del documento</title>
<meta property="og:title" content="Receta de tortillas &amp; más">
<meta name="twitter:title" content="Otro título">
<meta property="og:description" content="  La mejor   tortilla
de papas  ">
<meta property="og:site_name" content="Cocina Ejemplo">
<meta property="og:image" content="https://cdn.example.com/hero.jpg">
</head><body><h1>Tortilla</h1></body></html>`;

const PLAIN = `<html><head><title>
  Solo el título  </title><meta name="description" content="Una página sin Open Graph"><meta property="og:image" content="/relativa.jpg"></head><body></body></html>`;

const TWITTER = `<html><head><meta name="twitter:title" content="Hilo"><meta name="twitter:description" content="Lo que dice el hilo"><meta property="og:image" content="http://cdn.example.com/insegura.jpg"></head></html>`;

const NOW = Date.parse("2026-12-18T15:00:00Z");

function page(url: string, body: string, extra: Partial<FetchedPage> = {}): FetchedPage {
  return { url, status: 200, contentType: "text/html; charset=utf-8", headers: {}, body: Buffer.from(body), truncated: false, ...extra };
}

function setup(answer: (url: string) => FetchedPage | Promise<FetchedPage>) {
  const clock = { now: NOW };
  const fetched: string[] = [];
  const fetchPage: PageFetcher = async (url) => {
    fetched.push(url);
    return answer(url);
  };
  const previews = new LinkPreviews({ fetchPage, now: () => clock.now });
  return { clock, fetched, previews };
}

describe("what a page declares about itself", () => {
  it("prefers Open Graph, then Twitter, then the title, and keeps only an absolute https picture", () => {
    expect(previewMeta(ARTICLE)).toEqual({ title: "Receta de tortillas & más", description: "La mejor tortilla de papas", siteName: "Cocina Ejemplo", image: "https://cdn.example.com/hero.jpg" });
    expect(previewMeta(PLAIN)).toEqual({ title: "Solo el título", description: "Una página sin Open Graph" });
    expect(previewMeta(TWITTER)).toEqual({ title: "Hilo", description: "Lo que dice el hilo" });
  });

  it("gives nothing for a page without a title, and shortens what is too long", () => {
    expect(previewMeta("<html><head><meta property='og:description' content='Sin título'></head></html>")).toBeUndefined();
    const long = previewMeta(`<title>${"palabra ".repeat(60)}</title>`);
    expect(long?.title.length).toBeLessThanOrEqual(200);
    expect(long?.title.endsWith("…")).toBe(true);
  });
});

describe("link previews", () => {
  it("previews a page with the host it ends up on and a same-origin copy of its picture", async () => {
    const env = setup(() => page("https://www.example.com/receta", ARTICLE));
    const preview = await env.previews.preview("https://example.com/r");
    expect(preview).toEqual({
      url: "https://example.com/r",
      site: "example.com",
      title: "Receta de tortillas & más",
      description: "La mejor tortilla de papas",
      siteName: "Cocina Ejemplo",
      image: expect.stringMatching(/^\/api\/link-preview\/image\/[\w-]{32}$/),
    });
    expect(LinkPreview.parse(preview)).toEqual(preview);
  });

  it("answers from the cache for a day, and tries a link that gave nothing again after an hour", async () => {
    let fail = false;
    const env = setup((url) => (fail ? Promise.reject(new FetchError("timeout")) : page(url, ARTICLE)));
    await Promise.all([env.previews.preview("https://example.com/a"), env.previews.preview("https://example.com/a")]);
    await env.previews.preview("https://example.com/a");
    expect(env.fetched).toEqual(["https://example.com/a"]);
    env.clock.now += 23 * 3_600_000;
    expect(await env.previews.preview("https://example.com/a")).toBeDefined();
    expect(env.fetched).toHaveLength(1);
    env.clock.now += 2 * 3_600_000;
    fail = true;
    expect(await env.previews.preview("https://example.com/a")).toBeUndefined();
    expect(env.fetched).toHaveLength(2);
    env.clock.now += 30 * 60_000;
    expect(await env.previews.preview("https://example.com/a")).toBeUndefined();
    expect(env.fetched).toHaveLength(2);
    fail = false;
    env.clock.now += 31 * 60_000;
    expect(await env.previews.preview("https://example.com/a")).toBeDefined();
    expect(env.fetched).toHaveLength(3);
  });

  it("gives nothing for errors, walls, other kinds of files or a page without a title", async () => {
    const answers: Record<string, FetchedPage | FetchError> = {
      "https://example.com/caida": new FetchError("offline"),
      "https://example.com/404": page("https://example.com/404", ARTICLE, { status: 404 }),
      "https://example.com/muro": page("https://example.com/muro", "<title>Just a moment...</title>", { status: 200 }),
      "https://example.com/pdf": page("https://example.com/pdf", "%PDF-1.7", { contentType: "application/pdf" }),
      "https://example.com/vacia": page("https://example.com/vacia", "<html><body>hola</body></html>"),
    };
    const env = setup((url) => {
      const answer = answers[url]!;
      return answer instanceof FetchError ? Promise.reject(answer) : answer;
    });
    for (const url of Object.keys(answers)) expect(await env.previews.preview(url), url).toBeUndefined();
  });

  it("never reaches a private address, for the page or for its picture", async () => {
    const privateFetch: PageFetcher = (url, options) => safeFetch(url, { ...options, resolve: async () => ["10.0.0.5"] });
    const previews = new LinkPreviews({ fetchPage: privateFetch });
    expect(await previews.preview("https://intranet.example.com/")).toBeUndefined();
    expect(await previews.preview("http://127.0.0.1/admin")).toBeUndefined();
    expect(await previews.preview("http://169.254.169.254/latest/meta-data")).toBeUndefined();

    const fetched: string[] = [];
    const sneaky = new LinkPreviews({
      fetchPage: async (url, options) => {
        fetched.push(url);
        if (url === "https://example.com/") return page(url, `<title>Ok</title><meta property="og:image" content="https://cdn.example.com/x.jpg">`);
        return safeFetch(url, { ...options, resolve: async () => ["192.168.1.1"] });
      },
    });
    const preview = await sneaky.preview("https://example.com/");
    expect(await sneaky.image(preview!.image!.split("/").at(-1)!)).toBeUndefined();
    expect(fetched).toEqual(["https://example.com/", "https://cdn.example.com/x.jpg"]);
  });

  it("never opens a link that may do something when opened, such as a one-time login or an unsubscribe", async () => {
    const env = setup((url) => page(url, ARTICLE));
    for (const url of [
      "https://mail.example.com/unsubscribe?u=1",
      "https://app.example.com/auth/magic?id=2",
      "https://app.example.com/welcome?access_token=abc",
      "https://app.example.com/callback?code=xyz&state=1",
      "https://shop.example.com/orders/confirm",
      "https://app.example.com/password-reset/abc",
      "https://app.example.com/?session_id=1",
      "https://click.mail.example.com/ls/click?upn=u001.Xa9fK2bQ7mPz4LwR8sT1",
    ])
      expect(await env.previews.preview(url), url).toBeUndefined();
    expect(env.fetched).toEqual([]);
    expect(await env.previews.preview("https://www.youtube.com/watch?v=aqz-KE-bpKQ&si=x")).toBeDefined();
    expect(await env.previews.preview("https://github.com/owner/repo/tree/main/code")).toBeDefined();
    expect(await env.previews.preview("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBeDefined();
    expect(await env.previews.preview("https://news.example.com/2026/12/una-nota-con-titulo-largo-1a2b3c")).toBeDefined();
  });

  it("serves only pictures a preview found, only real pictures, and never an SVG", async () => {
    const images: Record<string, Partial<FetchedPage>> = {
      "https://cdn.example.com/hero.jpg": { contentType: "image/jpeg", body: Buffer.from([0xff, 0xd8, 0xff]) },
      "https://cdn.example.com/logo.svg": { contentType: "image/svg+xml", body: Buffer.from("<svg onload='x'/>") },
      "https://cdn.example.com/page": { contentType: "text/html" },
    };
    const env = setup((url) => (url.startsWith("https://cdn.") ? page(url, "", images[url]) : page(url, `<title>T</title><meta property="og:image" content="${new URL(url).searchParams.get("img")}">`)));
    const idOf = async (img: string) => (await env.previews.preview(`https://example.com/?img=${encodeURIComponent(img)}`))!.image!.split("/").at(-1)!;
    expect(await env.previews.image(await idOf("https://cdn.example.com/hero.jpg"))).toEqual({ type: "image/jpeg", body: Buffer.from([0xff, 0xd8, 0xff]) });
    expect(await env.previews.image(await idOf("https://cdn.example.com/logo.svg"))).toBeUndefined();
    expect(await env.previews.image(await idOf("https://cdn.example.com/page"))).toBeUndefined();
    expect(await env.previews.image("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBeUndefined();
  });
});

describe("link preview routes", () => {
  async function app(previews: LinkPreviews) {
    const server = Fastify();
    registerLinkPreviewRoutes(server, { requireOwner: (request) => request.headers["x-owner"] === "yes" }, previews);
    await server.ready();
    return server;
  }
  const owner = { "x-owner": "yes" };

  it("answers only the owner, a preview when there is one and 204 when there is not, so the link stays as it is", async () => {
    const env = setup((url) => (url.endsWith("/ok") ? page(url, ARTICLE) : Promise.reject(new FetchError("offline"))));
    const server = await app(env.previews);
    const ask = (url: string, headers: Record<string, string> = owner) => server.inject({ method: "GET", url: `/api/link-preview?url=${encodeURIComponent(url)}`, headers });
    expect((await ask("https://example.com/ok", {})).statusCode).toBe(401);
    const found = await ask("https://example.com/ok");
    expect(found.statusCode).toBe(200);
    expect(found.json()).toMatchObject({ site: "example.com", title: "Receta de tortillas & más" });
    expect((await ask("https://example.com/caida")).statusCode).toBe(204);
    expect((await ask("http://127.0.0.1/")).statusCode).toBe(400);
    expect((await ask("javascript:alert(1)")).statusCode).toBe(400);
    expect(env.fetched).toEqual(["https://example.com/ok", "https://example.com/caida"]);
  });

  it("serves a found picture with its type and nothing else", async () => {
    const env = setup((url) => (url.startsWith("https://cdn.") ? page(url, "", { contentType: "image/png", body: Buffer.from("png") }) : page(url, ARTICLE)));
    const server = await app(env.previews);
    const preview = (await server.inject({ method: "GET", url: "/api/link-preview?url=https%3A%2F%2Fexample.com%2F", headers: owner })).json<LinkPreview>();
    expect((await server.inject({ method: "GET", url: preview.image! })).statusCode).toBe(401);
    const image = await server.inject({ method: "GET", url: preview.image!, headers: owner });
    expect(image.statusCode).toBe(200);
    expect(image.headers["content-type"]).toBe("image/png");
    expect(image.body).toBe("png");
    expect((await server.inject({ method: "GET", url: "/api/link-preview/image/../../etc", headers: owner })).statusCode).toBe(404);
  });
});
