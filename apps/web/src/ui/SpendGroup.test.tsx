import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SERVICES, SpendGroup, monthName, usd, type SpendData } from "./SpendGroup.js";

const data: SpendData = {
  month: "2026-12",
  items: [
    { service: "server", name: "Servidor", amountUsd: 24, measured: false, paidAt: "2026-12-05T12:00:00.000Z", detail: [] },
    { service: "elevenlabs", name: "Voz (ElevenLabs)", measured: false, detail: ["Plan starter"], warning: "Revisá el pago." },
    { service: "groq", name: "Transcripción (Groq)", amountUsd: 0.12, measured: true, detail: ["120 min de audio este mes"] },
  ],
  totalUsd: 24.12,
  paidUsd: 24,
  missingUsd: 0.12,
  withoutAmount: ["elevenlabs"],
};

describe("SpendGroup", () => {
  it("shows the month, the total and how much is left", () => {
    const html = renderToStaticMarkup(<SpendGroup initialData={data} />);
    expect(html).toContain("Diciembre 2026");
    expect(html).toContain("USD 24,12");
    expect(html).toContain("Ya pagaste USD 24,00 · falta USD 0,12");
  });

  it("gives every unpaid service a button to pay it and a plain «Ya pagué»", () => {
    const html = renderToStaticMarkup(<SpendGroup initialData={data} />);
    expect(html).toContain('href="https://elevenlabs.io/app/subscription"');
    expect(html).toContain('href="https://console.groq.com/settings/billing"');
    expect(html).not.toContain("https://my.vultr.com/billing/");
    expect(html).toContain("Pagar en ElevenLabs");
    expect(html).toContain("Ya pagué");
    expect(html).toContain("Deshacer");
    expect(html).toContain("Poné cuánto pagás por mes");
    expect(html).toContain("Revisá el pago.");
    expect(html).toContain("Donde vive JARVIS");
  });

  it("says when everything is paid", () => {
    const paid = { ...data, missingUsd: 0, paidUsd: 24.12, items: data.items.map((item) => ({ ...item, paidAt: "2026-12-05T12:00:00.000Z" })) };
    expect(renderToStaticMarkup(<SpendGroup initialData={paid} />)).toContain("Todo pagado este mes.");
  });

  it("only sends the owner to the providers' own pages", () => {
    for (const service of Object.values(SERVICES)) expect(service.payUrl).toMatch(/^https:\/\/(my\.vultr\.com|elevenlabs\.io|console\.groq\.com)\//);
    expect(monthName("2027-01")).toBe("Enero 2027");
    expect(usd(1234.5)).toBe("USD 1.234,50");
  });
});
