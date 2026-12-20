import { describe, expect, it } from "vitest";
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
