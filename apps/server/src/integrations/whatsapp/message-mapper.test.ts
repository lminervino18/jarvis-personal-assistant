import { describe, expect, it } from "vitest";
import { quoteOf } from "./message-mapper.js";

describe("quoteOf", () => {
  it("gives the id and a label of the quoted photo", () => {
    const message = { extendedTextMessage: { text: "usá esta", contextInfo: { stanzaId: "Q1", quotedMessage: { imageMessage: { caption: "la cancha" } } } } };
    expect(quoteOf(message)).toEqual({ id: "Q1", text: "[foto] la cancha" });
  });

  it("is undefined when nothing is quoted", () => {
    expect(quoteOf({ conversation: "hola" })).toBeUndefined();
  });
});
