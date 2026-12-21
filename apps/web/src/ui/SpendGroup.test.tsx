import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SpendGroup, monthName, usd, type SpendData } from "./SpendGroup.js";

const data: SpendData = {
  month: "2026-12",
  items: [
    { service: "server", name: "Servidor", amountUsd: 24, measured: false, paidAt: "2026-12-05T12:00:00.000Z", detail: [] },
    { service: "elevenlabs", name: "ElevenLabs (voz)", measured: false, detail: ["Plan starter"], warning: "Revisá el pago." },
    { service: "groq", name: "Groq (transcripción)", amountUsd: 0.12, measured: true, detail: ["120 min de audio este mes · 400 pedidos"] },
  ],
  totalUsd: 24.12,
  paidUsd: 24,
  missingUsd: 0.12,
  withoutAmount: ["elevenlabs"],
};

describe("SpendGroup", () => {
  it("shows the month, what is paid and what is missing", () => {
    const html = renderToStaticMarkup(<SpendGroup initialData={data} />);
    expect(html).toContain("diciembre 2026");
    expect(html).toContain("Pagado USD 24,00");
    expect(html).toContain("Falta pagar USD 0,12");
    expect(html).toContain("Falta cargar el monto de ElevenLabs (voz)");
    expect(html).toContain("Falta pagar</span>");
    expect(html).toContain("Revisá el pago.");
    expect(html).toContain("120 min de audio");
    expect(html).toContain('aria-label="Marcar ElevenLabs (voz) como pagado"');
    expect(html).toContain('aria-label="Desmarcar Servidor como pagado"');
    expect(html).not.toContain('aria-label="Monto mensual de Groq');
  });

  it("formats months and dollars", () => {
    expect(monthName("2027-01")).toBe("enero 2027");
    expect(usd(1234.5)).toBe("USD 1.234,50");
  });
});
