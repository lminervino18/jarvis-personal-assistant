import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fetchLatest, isNewer } from "./update.js";
import { describeAction, isHttpUrl, isRepeating, pageText } from "./actions.js";
import { DEFAULT_POSITION, LARGE_CARD, MAX_MESSAGES, clampCard, resizeFrom, emptyThread, placeWidget, positionFrom, shouldCapture, withMessage, withStatus } from "./chat.js";
import { CoreAnimator, coreStyles, mixColor, palette, smoothLevel, targetLevel } from "./core.js";
import { normalizeAddress, plainSpeech } from "./jarvis.js";

describe("address", () => {
  it("accepts https and this computer, nothing else", () => {
    expect(normalizeAddress("https://jarvis.example.com/")).toBe("https://jarvis.example.com");
    expect(normalizeAddress("http://localhost:8080/x")).toBe("http://localhost:8080");
    expect(normalizeAddress("http://jarvis.example.com")).toBeNull();
    expect(normalizeAddress("nada")).toBeNull();
  });
});

describe("speech", () => {
  it("drops markdown and links before speaking", () => {
    expect(plainSpeech("**Hola**\n- uno\n- dos https://a.com/x ok")).toBe("Hola uno dos el enlace ok");
    expect(plainSpeech("a".repeat(900))).toHaveLength(600);
  });
});

describe("page helpers", () => {
  it("describes steps and checks addresses", () => {
    expect(describeAction({ type: "click", id: 3 })).toBe("clic en [3]");
    expect(describeAction({ type: "type", id: 2, text: "hola", submit: true })).toBe("escribir «hola» en [2] y Enter");
    expect(isHttpUrl("https://a.com")).toBe(true);
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
    expect(pageText("a   b\n\n\n\nc")).toBe("a b\n\nc");
  });
});

describe("core", () => {
  it("rises fast and falls slowly", () => {
    expect(smoothLevel(0, 1, 60)).toBeGreaterThan(0.6);
    expect(smoothLevel(1, 0, 60)).toBeGreaterThan(0.7);
  });

  it("reads the level of the side the state listens to", () => {
    const levels = { input: 0.8, output: 0.3 };
    expect(targetLevel(coreStyles.listening, levels)).toBe(0.8);
    expect(targetLevel(coreStyles.speaking, levels)).toBe(0.3);
    expect(targetLevel(coreStyles.thinking, levels)).toBe(0);
  });

  it("moves its color toward the state and keeps still when motion is reduced", () => {
    expect(mixColor([0, 0, 0], [100, 200, 50], 0.5)).toEqual([50, 100, 25]);
    const animator = new CoreAnimator();
    const before = [...animator.angles];
    animator.step(500, coreStyles.error, { input: 0, output: 0 }, true);
    expect(animator.angles).toEqual(before);
    expect(animator.color).not.toEqual(palette.dim);
  });
});

describe("updates", () => {
  it("compares versions number by number", () => {
    expect(isNewer("0.10.0", "0.9.5")).toBe(true);
    expect(isNewer("0.2.0", "0.2.0")).toBe(false);
    expect(isNewer("0.1.9", "0.2.0")).toBe(false);
    expect(isNewer("1", "0.9.9")).toBe(true);
  });

  it("offers a newer version with links only on the server's own origin", async () => {
    const answer = { version: "0.3.0", zip: "https://jarvis.test/extension/zip/x", guide: "https://evil.test/guia" };
    const info = await fetchLatest(async () => new Response(JSON.stringify(answer)), "https://jarvis.test", "x", "0.2.0");
    expect(info).toEqual({ version: "0.3.0", zip: "https://jarvis.test/extension/zip/x", guide: null });
    expect(await fetchLatest(async () => new Response(JSON.stringify({ ...answer, version: "0.2.0" })), "https://jarvis.test", "x", "0.2.0")).toBeNull();
    expect(await fetchLatest(async (_url, init) => (init.signal ? new Response("{}", { status: 404 }) : new Response("{}")), "https://jarvis.test", "x", "0.2.0")).toBeNull();
    expect(await fetchLatest(async () => new Response("{}", { status: 404 }), "https://jarvis.test", "x", "0.2.0")).toBeNull();
  });
});

describe("manifest", () => {
  it("pins the extension id with a public key, so updating from another folder keeps the saved key and options", () => {
    const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
    expect(manifest.key).toMatch(/^[A-Za-z0-9+/=]{300,}$/);
  });
});

describe("agent steps", () => {
  it("describes the new actions and stops loops", () => {
    expect(describeAction({ type: "open", url: "https://a.com" })).toBe("abrir en otra pestaña https://a.com");
    expect(describeAction({ type: "switch", n: 1 })).toBe("pasar a la pestaña 1");
    expect(describeAction({ type: "back" })).toBe("volver atrás");
    const click = JSON.stringify({ type: "click", id: 1 });
    expect(isRepeating([click, click])).toBe(false);
    expect(isRepeating([click, click, click])).toBe(true);
    expect(isRepeating([click, "x", click, click])).toBe(false);
    const scroll = JSON.stringify({ type: "scroll", dy: 600 });
    expect(isRepeating(Array(5).fill(scroll))).toBe(false);
    expect(isRepeating(Array(6).fill(scroll))).toBe(true);
    expect(isRepeating([])).toBe(false);
  });
});

describe("chat widget", () => {
  const view = { width: 1200, height: 800 };
  const size = { width: 360, height: 460 };

  it("keeps a short thread and its status", () => {
    let thread = emptyThread();
    for (let index = 0; index < MAX_MESSAGES + 5; index += 1) thread = withMessage(thread, "user", String(index), index);
    expect(thread.messages).toHaveLength(MAX_MESSAGES);
    expect(thread.messages[0].text).toBe("5");
    expect(withStatus(thread, "working", "Buscando").status).toEqual({ phase: "working", label: "Buscando" });
  });

  it("remembers the place as a fraction of the window and keeps it on screen", () => {
    const corner = placeWidget(DEFAULT_POSITION, view, size);
    expect(corner).toEqual({ x: 1200 - 360 - 12, y: 800 - 460 - 12 });
    expect(placeWidget({ fx: 0, fy: 0 }, view, size)).toEqual({ x: 12, y: 12 });
    const dragged = positionFrom({ x: 300, y: 200 }, view, size);
    expect(placeWidget(dragged, view, size)).toEqual({ x: 300, y: 200 });
    const small = placeWidget(dragged, { width: 600, height: 500 }, size);
    expect(small.x).toBeLessThanOrEqual(600 - 360 - 12);
    expect(small.y).toBeLessThanOrEqual(500 - 460 - 12);
    expect(positionFrom({ x: -50, y: 9000 }, view, size)).toEqual({ fx: 0, fy: 1 });
  });

  it("takes a screenshot only when it helps", () => {
    const base = { step: 1, active: true, wantScreen: true, previousFailed: false, elements: 10 };
    expect(shouldCapture({ ...base, step: 0 })).toBe(true);
    expect(shouldCapture(base)).toBe(false);
    expect(shouldCapture({ ...base, step: 3 })).toBe(true);
    expect(shouldCapture({ ...base, previousFailed: true })).toBe(true);
    expect(shouldCapture({ ...base, elements: 0 })).toBe(true);
    expect(shouldCapture({ ...base, step: 0, active: false })).toBe(false);
    expect(shouldCapture({ ...base, step: 0, wantScreen: false })).toBe(false);
  });
});

describe("new actions and resizing", () => {
  it("describes select, key and hover", () => {
    expect(describeAction({ type: "select", id: 4, option: "Argentina" })).toBe("elegir «Argentina» en [4]");
    expect(describeAction({ type: "key", key: "Enter" })).toBe("apretar Enter");
    expect(describeAction({ type: "hover", id: 2 })).toBe("pasar el mouse por [2]");
  });

  it("keeps the card between a minimum and the window", () => {
    const view = { width: 1000, height: 700 };
    expect(clampCard({ width: 10, height: 10 }, view)).toEqual({ width: 300, height: 260 });
    expect(clampCard(LARGE_CARD, { width: 400, height: 500 })).toEqual({ width: 376, height: 476 });
  });

  it("resizes from the corner it is dragged and keeps the opposite one still", () => {
    const view = { width: 1000, height: 700 };
    const start = { x: 600, y: 300, width: 360, height: 380 };
    const grown = resizeFrom(start, { x: -100, y: -80 }, { left: true, top: true }, view);
    expect(grown.card).toEqual({ width: 460, height: 460 });
    expect(grown.point).toEqual({ x: 500, y: 220 });
    expect(grown.point.x + grown.card.width).toBe(start.x + start.width);
  });
});
