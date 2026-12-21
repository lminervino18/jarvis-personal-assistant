import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BuildChatMessage } from "@jarvis/contracts";
import { openSecrets, SecretRequest } from "./BuildSecret.js";

const message = (over: Partial<BuildChatMessage>): BuildChatMessage => ({ id: 1, role: "assistant", text: "Necesito el token", at: "2026-12-21T12:00:00Z", ...over });

describe("secret requests", () => {
  it("are open only until the owner writes something after them", () => {
    const ask = message({ id: 5, secret: "azure-token" });
    expect(openSecrets([ask])).toEqual([ask]);
    expect(openSecrets([ask, message({ id: 6, role: "owner", text: "listo" })])).toEqual([]);
    expect(openSecrets([message({ id: 7 })])).toEqual([]);
  });

  it("show a masked field that says where the value goes for each supported slot", () => {
    const azure = renderToStaticMarkup(<SecretRequest message={message({ id: 5, secret: "azure-token" })} sessionId="s1" online />);
    expect(azure).toContain('type="password"');
    expect(azure).toContain("Token de Azure DevOps");
    expect(azure).toContain("No queda en el chat");
    expect(azure).toContain("disabled");

    const vercel = renderToStaticMarkup(<SecretRequest message={message({ id: 6, secret: "vercel-token" })} sessionId="s1" online />);
    expect(vercel).toContain("Token de Vercel");
  });
});
