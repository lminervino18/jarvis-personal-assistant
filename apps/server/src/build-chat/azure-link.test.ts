import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TokenCipher } from "../crypto/token-cipher.js";
import { SpendSecret } from "../spend/vultr.js";
import { AzureLink } from "./azure-link.js";

const input = { organization: "acme", project: "app", pat: "p".repeat(30), buildPipeline: 2, signPipeline: 1 };
const reply = (status: number) => (async () => new Response(JSON.stringify({ value: [] }), { status })) as unknown as typeof fetch;

function link(status: number, env: Record<string, string | undefined> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "azure-"));
  const cipher = TokenCipher.fromEnv({ TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") });
  return new AzureLink(cipher ? new SpendSecret(join(dir, "k"), cipher, "azure:devops") : undefined, env, reply(status));
}

describe("AzureLink", () => {
  it("keeps what the owner pasted only when Azure accepts it", async () => {
    const bad = link(401);
    expect(await bad.connect(input)).toBe("invalid_key");
    expect(bad.summary().linked).toBe(false);
    const good = link(200);
    expect(await good.connect(input)).toBe("ok");
    expect(good.summary()).toEqual({ linked: true, source: "app", organization: "acme", project: "app" });
    expect(JSON.stringify(good.summary())).not.toContain("ppp");
    expect(good.client()).toBeDefined();
    good.disconnect();
    expect(good.client()).toBeUndefined();
  });

  it("an outage is not a wrong token", async () => {
    expect(await link(503).connect(input)).toBe("unavailable");
  });

  it("the server's own settings win and are reported as such", () => {
    const env = { AZURE_DEVOPS_ORG: "srv", AZURE_DEVOPS_PROJECT: "p", AZURE_DEVOPS_PAT: "t".repeat(30), AZURE_DEVOPS_BUILD_PIPELINE: "2", AZURE_DEVOPS_SIGN_PIPELINE: "1" };
    expect(link(200, env).summary()).toMatchObject({ linked: true, source: "server", organization: "srv" });
  });

  it("rotates the token of an existing connection and rejects malformed inputs cleanly", async () => {
    const fresh = link(200);
    expect(await fresh.setToken("n".repeat(30))).toBe("not_configured");
    expect(await fresh.connect({ ...input, pat: "corto" })).toBe("invalid_key");
    expect(await fresh.connect(input)).toBe("ok");
    expect(await fresh.setToken("n".repeat(30))).toBe("ok");
    expect(fresh.summary()).toEqual({ linked: true, source: "app", organization: "acme", project: "app" });
  });
});
