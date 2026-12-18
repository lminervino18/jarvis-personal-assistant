import type { LinkPreview } from "@jarvis/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CardActions } from "../cards/actions.js";
import type { ThreadMessage } from "./thread.js";
import { MessageView } from "../ui/MessageView.js";
import { knownLinkPreview, loadLinkPreview } from "./link-preview-api.js";
import { LinkPreviewCard } from "./link-previews.js";

const preview: LinkPreview = {
  url: "https://news.example.test/nota",
  site: "news.example.test",
  title: "Una nota de ejemplo",
  description: "Lo que la página dice de sí misma.",
  siteName: "Noticias Ejemplo",
  image: "/api/link-preview/image/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
};

function answer(status: number, body?: unknown) {
  const fetch = vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function message(text: string, streaming: boolean): ThreadMessage {
  return { id: "m1", turnId: "t1", role: "assistant", text, at: "2026-12-18T15:00:00Z", interrupted: false, cards: [], streaming, local: false, unsent: false };
}

const render = (text: string, streaming = false) => renderToStaticMarkup(<MessageView message={message(text, streaming)} actions={{} as CardActions} />);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("link previews", () => {
  it("asks the server once per link and keeps only a well-formed answer", async () => {
    const fetch = answer(200, preview);
    await Promise.all([loadLinkPreview("https://news.example.test/nota"), loadLinkPreview("https://news.example.test/nota")]);
    expect(await loadLinkPreview("https://news.example.test/nota")).toEqual(preview);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]).toEqual(["/api/link-preview?url=https%3A%2F%2Fnews.example.test%2Fnota", { credentials: "same-origin" }]);

    answer(200, { ...preview, image: "https://tracker.example.test/pixel.gif" });
    expect(await loadLinkPreview("https://bad.example.test/")).toBeNull();
    answer(204);
    expect(await loadLinkPreview("https://empty.example.test/")).toBeNull();
    expect(knownLinkPreview("https://empty.example.test/")).toBeNull();

    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
    expect(await loadLinkPreview("https://offline.example.test/")).toBeNull();
    expect(knownLinkPreview("https://offline.example.test/")).toBeUndefined();
  });

  it("shows a known preview only once the message finished arriving, below the text and with the link's actions", async () => {
    answer(200, preview);
    await loadLinkPreview("https://news.example.test/nota");
    const text = "Te dejo la nota: https://news.example.test/nota";
    expect(render(text, true)).not.toContain("link-preview");
    const html = render(text);
    expect(html.indexOf("message-text")).toBeLessThan(html.indexOf('class="link-previews"'));
    expect(html).toContain('<p class="link-preview-site">Noticias Ejemplo · news.example.test</p>');
    expect(html).toContain('<p class="link-preview-title">Una nota de ejemplo</p>');
    expect(html).toContain('src="/api/link-preview/image/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" alt=""');
    expect(html).toContain('href="https://news.example.test/nota" target="_blank" rel="noopener noreferrer" aria-label="Abrir Una nota de ejemplo">Abrir</a>');
    expect(html).toContain("Copiar link");
    expect(html).toContain("Compartir");
  });

  it("takes no room and changes nothing when a link has no preview or lives in a code or ready-to-send block", async () => {
    answer(204);
    await loadLinkPreview("https://empty.example.test/");
    const html = render("Mirá https://empty.example.test/");
    expect(html).toContain('<div class="link-previews"></div>');
    expect(html).toContain('href="https://empty.example.test/"');
    expect(render("```mensaje Para Juan\nhttps://news.example.test/nota\n```")).not.toContain("link-preview");
    expect(render("```\nhttps://news.example.test/nota\n```")).not.toContain("link-preview");
    expect(render("Sin links.")).not.toContain("link-preview");
  });

  it("shows only the site when the page names nothing else, and no picture when it has none", () => {
    const html = renderToStaticMarkup(<LinkPreviewCard link="https://plain.example.test/" preview={{ url: "https://plain.example.test/", site: "plain.example.test", title: "Página simple" }} />);
    expect(html).toContain('data-pictured="false"');
    expect(html).not.toContain("<img");
    expect(html).toContain('<p class="link-preview-site">plain.example.test</p>');
    expect(html).not.toContain("link-preview-description");
  });
});
