import { describe, expect, it } from "vitest";
import { shownWords, speechText } from "./speech-line.js";

const timed = (text: string) => text.split(" ").map((word, index) => ({ text: word, startMs: index * 100, endMs: index * 100 + 80 }));

describe("speechText", () => {
  it("says the respelled words and the direction, and shows neither", () => {
    const line = speechText({ text: "Tu página web, lista", direction: "warm, calm" }, [{ word: "web", say: "ueb dos" }], "eleven_v4");
    expect(line.said).toBe("[warm, calm] Tu página ueb dos, lista.");
    const words = shownWords(timed(line.said), [line]);
    expect(words.map((word) => word.text)).toEqual(["Tu", "página", "web,", "lista."]);
    expect(words[0]!.startMs).toBe(200);
    expect(words[2]).toMatchObject({ startMs: 400, endMs: 580 });
  });

  it("gives directions and phonetics only to the models that read them", () => {
    const line = { text: "El panel", direction: "calm" };
    const rules = [{ word: "panel", say: "/paˈnel/" }];
    expect(speechText(line, rules, "eleven_v4").said).toBe("[calm] El /paˈnel/.");
    expect(speechText(line, rules, "eleven_multilingual_v2").said).toBe("El panel.");
  });

  it("refuses a take with other words", () => {
    expect(() => shownWords(timed("uno dos"), [speechText({ text: "uno" }, [], "eleven_v4")])).toThrow("does not match");
  });
});
