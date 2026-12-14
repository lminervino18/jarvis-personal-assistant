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
    expect(html.match(/<select/g)).toHaveLength(9);
    expect(html).toContain("Aprobaciones");
    expect(html).toContain("Lecturas de chats");
    expect(html).toMatch(/data-level="quiet"[^>]*>(?:(?!<\/select>).)*<option value="quiet" selected="">En silencio<\/option>/);
    expect(html).toMatch(/data-level="off"[^>]*>(?:(?!<\/select>).)*<option value="off" selected="">Nunca<\/option>/);
    expect(html).toContain("sin sonido ni vibración");
  });
});
