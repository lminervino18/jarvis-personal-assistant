import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SERVICES, SpendGroup, monthName, usd, type SpendData } from "./SpendGroup.js";

const data: SpendData = {
  month: "2026-12",
  items: [
    { service: "server", name: "Servidor", amountUsd: 24, status: "paid", paidAt: "2026-12-05T12:00:00.000Z", source: "provider", detail: ["Último pago el 5/12"], link: { provider: "vultr", linked: true } },
    { service: "elevenlabs", name: "Voz (ElevenLabs)", status: "unpaid", source: "manual", detail: [], warning: "Revisá el pago." },
    { service: "groq", name: "Transcripción (Groq)", amountUsd: 0.12, status: "later", source: "provider", detail: ["120 min de audio este mes", "Se cobra solo a fin de mes"] },
  ],
  totalUsd: 24.12,
  paidUsd: 24,
  missingUsd: 0,
  withoutAmount: ["elevenlabs"],
};

describe("SpendGroup", () => {
  it("shows the month, the total, what is paid and what charges later", () => {
    const html = renderToStaticMarkup(<SpendGroup initialData={data} />);
    expect(html).toContain("Diciembre 2026");
    expect(html).toContain("USD 24,12");
    expect(html).toContain("Todo pagado este mes");
    expect(html).toContain("USD 0,12 se cobran a fin de mes");
    expect(html).toContain("Se cobra a fin de mes");
  });

  it("gives an unpaid service a button to pay and a way to link the server by itself", () => {
    const html = renderToStaticMarkup(<SpendGroup initialData={{ ...data, missingUsd: 6, items: [{ ...data.items[0]!, status: "unpaid", source: "manual", link: { provider: "vultr", linked: false } }, ...data.items.slice(1)] }} />);
    expect(html).toContain('href="https://my.vultr.com/billing/"');
    expect(html).toContain("Pagar en Vultr");
    expect(html).toContain("Ya pagué");
    expect(html).toContain("Conectar Vultr para verlo solo");
    expect(html).toContain("Revisá el pago.");
    expect(html).toContain("Donde vive JARVIS");
  });

  it("does not ask to mark as paid what the provider already says is paid", () => {
    const settled = { ...data, items: [data.items[0]!, { ...data.items[1]!, status: "paid" as const, source: "provider" as const, warning: undefined }, data.items[2]!] };
    const html = renderToStaticMarkup(<SpendGroup initialData={settled} />);
    expect(html).not.toContain("Ya pagué");
    expect(html).not.toContain("Pagar en Vultr");
    expect(html).toContain("Desconectar Vultr");
  });

  it("keeps the free services in sight with USD 0, and lets one be loaded if it starts to charge", () => {
    const watched = [
      { service: "vercel", name: "Vercel", watched: true, what: "Donde se publican tus proyectos", payUrl: "https://vercel.com/account/billing", amountUsd: 0, status: "free" as const, source: "manual" as const, detail: ["Plan hobby"] },
      { service: "github", name: "GitHub", watched: true, what: "Tu código", payUrl: "https://github.com/settings/billing", amountUsd: 4, status: "unpaid" as const, source: "manual" as const, detail: [], warning: "Tu plan de GitHub es de pago." },
    ];
    const html = renderToStaticMarkup(<SpendGroup initialData={{ ...data, items: [...data.items, ...watched] }} />);
    expect(html).toContain("Gratis, pero los vigilo");
    expect(html).toContain("Vercel");
    expect(html).toContain("Plan hobby");
    expect(html).toContain("Vercel: gratis. Tocá para cargar cuánto pagás");
    expect(html).toContain("Tu plan de GitHub es de pago.");
    expect(html).toContain('href="https://github.com/settings/billing"');
  });

  it("offers to connect Cloudflare from the backups card and shows what R2 holds", () => {
    const backups = { service: "backups", name: "Copias de seguridad", watched: true, what: "Una copia cifrada por día en Cloudflare R2", amountUsd: 0, status: "free" as const, source: "provider" as const, detail: ["1,2 GB guardados de 10 GB gratis", "30 archivos"], link: { provider: "cloudflare" as const, linked: false } };
    const html = renderToStaticMarkup(<SpendGroup initialData={{ ...data, items: [...data.items, backups] }} />);
    expect(html).toContain("Conectar Cloudflare para ver el uso");
    expect(html).toContain("1,2 GB guardados de 10 GB gratis");
    const linked = renderToStaticMarkup(<SpendGroup initialData={{ ...data, items: [...data.items, { ...backups, link: { provider: "cloudflare" as const, linked: true } }] }} />);
    expect(linked).toContain("Desconectar Cloudflare");
    expect(linked).not.toContain("Conectar Cloudflare para ver el uso");
  });

  it("says when everything is paid", () => {
    const paid = { ...data, missingUsd: 0, paidUsd: 24.12 };
    expect(renderToStaticMarkup(<SpendGroup initialData={paid} />)).toContain("Todo pagado este mes");
  });

  it("only sends the owner to the providers' own pages", () => {
    for (const service of Object.values(SERVICES)) expect(service.payUrl).toMatch(/^https:\/\/(my\.vultr\.com|elevenlabs\.io|console\.groq\.com)\//);
    expect(monthName("2027-01")).toBe("Enero 2027");
    expect(usd(1234.5)).toBe("USD 1.234,50");
  });
});
