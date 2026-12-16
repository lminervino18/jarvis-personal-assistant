import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { NotificationLevels } from "../notifications/api.js";
import { NotificationLevelsGroup } from "./NotificationLevelsGroup.js";

const LEVELS: NotificationLevels = {
  approvals: "sound",
  reminders: "sound",
  whatsapp: "sound",
  leads: "sound",
  agents: "quiet",
  creations: "sound",
  downloads: "sound",
  server: "sound",
  studies: "off",
};

describe("NotificationLevelsGroup", () => {
  it("lists every kind of alert with the level the owner chose for it", () => {
    const html = renderToStaticMarkup(<NotificationLevelsGroup initialLevels={LEVELS} />);
    expect(html.match(/role="radiogroup"/g)).toHaveLength(9);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(9);
    expect(html).toContain("Aprobaciones");
    expect(html).toContain("Lecturas de chats");
    expect(html).toMatch(/aria-label="Cómo te llega: Agentes"(?:(?!radiogroup).)*data-level="quiet" aria-checked="true" aria-label="En silencio" tabindex="0"/);
    expect(html).toMatch(/aria-label="Cómo te llega: Lecturas de chats"(?:(?!radiogroup).)*data-level="off" aria-checked="true" aria-label="Nunca"/);
    expect(html).toMatch(/aria-label="Cómo te llega: Agentes"(?:(?!radiogroup).)*data-level="sound" aria-checked="false" aria-label="Suena" tabindex="-1"/);
    expect(html).toContain("sin sonido ni vibración");
  });
});
