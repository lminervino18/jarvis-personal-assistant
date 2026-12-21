import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fetchLatest, isNewer } from "./update.js";
import { describeAction, isHttpUrl, pageText } from "./actions.js";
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
