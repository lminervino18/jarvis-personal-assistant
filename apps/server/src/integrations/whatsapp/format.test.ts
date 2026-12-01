import { describe, expect, it } from "vitest";
import { toWhatsAppText } from "./format.js";

describe("toWhatsAppText", () => {
  it("turns the chat's Markdown into WhatsApp marks", () => {
    expect(toWhatsAppText("Ahí va **todo** el resumen")).toBe("Ahí va *todo* el resumen");
    expect(toWhatsAppText("## Gastos\n**Cancha**: 12000")).toBe("*Gastos*\n*Cancha*: 12000");
    expect(toWhatsAppText("~~mal~~ bien")).toBe("~mal~ bien");
    expect(toWhatsAppText("* uno\n* dos\n- tres")).toBe("- uno\n- dos\n- tres");
    expect(toWhatsAppText("Mirá [la página](https://p.example/x) y https://p.example/y")).toBe("Mirá la página: https://p.example/x y https://p.example/y");
    expect(toWhatsAppText("[https://a.example](https://a.example)")).toBe("https://a.example");
  });

  it("leaves what is already WhatsApp, and code, as it is", () => {
    expect(toWhatsAppText("Dice *importante* y _suave_ y ~tachado~")).toBe("Dice *importante* y _suave_ y ~tachado~");
    expect(toWhatsAppText("usá `**x**` así\n```\n**y**\n```")).toBe("usá `**x**` así\n```\n**y**\n```");
    expect(toWhatsAppText("2 * 3 * 4")).toBe("2 * 3 * 4");
  });

  it("does not touch links, names, powers, numbers or sums that only look like Markdown", () => {
    expect(toWhatsAppText("https://a.example/x__y__z y https://a.example/~~a~~")).toBe("https://a.example/x__y__z y https://a.example/~~a~~");
    expect(toWhatsAppText("el archivo __init__.py")).toBe("el archivo __init__.py");
    expect(toWhatsAppText("2**3 y 4**5")).toBe("2**3 y 4**5");
    expect(toWhatsAppText("# 1 en ventas\n+ 5 grados")).toBe("# 1 en ventas\n+ 5 grados");
    expect(toWhatsAppText("**uno\n\ndos**")).toBe("**uno\n\ndos**");
  });

  it("handles bold italic and keeps a text of only a rule", () => {
    expect(toWhatsAppText("***ojo***")).toBe("*_ojo_*");
    expect(toWhatsAppText("---")).toBe("");
  });

  it("drops rules and extra blank lines", () => {
    expect(toWhatsAppText("uno\n\n---\n\n\n\ndos")).toBe("uno\n\ndos");
  });
});
