import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConnectionsGroup } from "./ConnectionsGroup.js";

describe("ConnectionsGroup", () => {
  it("prompts to reconnect Gmail when connected without mailbox management permissions", () => {
    const html = renderToStaticMarkup(
      <ConnectionsGroup
        initialState={{
          whatsapp: null,
          gmail: {
            available: true,
            accounts: [{ label: "personal", email: "loren.prueba@example.test", status: "connected", drive: true, manage: false }],
          },
          github: { available: false, account: null },
        }}
      />,
    );
    expect(html).toContain("loren.prueba@example.test");
    expect(html).toContain("Reconectar para ordenar y borrar");
    expect(html).toContain('href="/api/integrations/google/start?label=personal"');
    expect(html).toContain("Reconectar");
  });

  it("shows Gmail as connected with disconnect once mailbox management permissions are granted", () => {
    const html = renderToStaticMarkup(
      <ConnectionsGroup
        initialState={{
          whatsapp: null,
          gmail: {
            available: true,
            accounts: [{ label: "personal", email: "loren.prueba@example.test", status: "connected", drive: true, manage: true }],
          },
          github: { available: false, account: null },
        }}
      />,
    );
    expect(html).toContain("loren.prueba@example.test");
    expect(html).not.toContain("Reconectar para ordenar y borrar");
    expect(html).toContain('aria-label="Desconectar Gmail personal"');
  });

  it("offers to connect Google Calendar until the personal account grants it", () => {
    const render = (calendar: boolean) =>
      renderToStaticMarkup(
        <ConnectionsGroup
          initialState={{
            whatsapp: null,
            gmail: { available: true, accounts: [{ label: "personal", email: "loren.prueba@example.test", status: "connected", drive: true, manage: true, calendar }] },
            github: { available: false, account: null },
          }}
        />,
      );
    const missing = render(false);
    expect(missing).toContain('alt="Google Calendar"');
    expect(missing.match(/href="\/api\/integrations\/google\/start\?label=personal"/g)).toHaveLength(1);
    const granted = render(true);
    expect(granted).toContain("Tu agenda en el calendario «JARVIS»");
    expect(granted).toContain('aria-label="Desconectar Google Calendar"');
    expect(granted).not.toContain('href="/api/integrations/google/start?label=personal"');
  });
});
