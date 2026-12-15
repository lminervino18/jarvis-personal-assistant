import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DevicesGroup, lastUse, type DeviceAccess } from "./DevicesGroup.js";

const phone: DeviceAccess = { id: "d1", name: "App del iPhone", createdAt: "2026-12-14T10:00:00.000Z", lastSeenAt: null, revokedAt: null, scopes: ["capture"] };
const terminal: DeviceAccess = { ...phone, id: "d2", name: "ARC", scopes: null };

describe("DevicesGroup", () => {
  it("lists each device with what its access is for and a revoke button", () => {
    const html = renderToStaticMarkup(<DevicesGroup initialDevices={[phone, terminal]} />);
    expect(html).toContain("App del iPhone");
    expect(html).toContain("Compartir con JARVIS · Todavía sin usar");
    expect(html).toContain("Terminal de voz");
    expect(renderToStaticMarkup(<DevicesGroup initialDevices={[{ ...phone, scopes: ["capture", "glance"] }]} />)).toContain("Compartir y widgets");
    expect(html).toContain('aria-label="Revocar App del iPhone"');
    expect(html).toContain('aria-label="Revocar ARC"');
  });

  it("says so when no device has its own access", () => {
    const html = renderToStaticMarkup(<DevicesGroup initialDevices={[]} />);
    expect(html).toContain("Ningún dispositivo tiene acceso propio todavía.");
    expect(html).not.toContain("Revocar");
  });

  it("tells when a device was last used", () => {
    const now = new Date(2026, 11, 15, 18, 0);
    expect(lastUse({ ...phone, lastSeenAt: new Date(2026, 11, 15, 9, 5).toISOString() }, now)).toBe("Usado hoy a las 09:05");
    expect(lastUse({ ...phone, lastSeenAt: new Date(2026, 11, 12, 9, 5).toISOString() }, now)).toBe("Usado el 12/12");
  });
});
