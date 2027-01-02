import { describe, expect, it } from "vitest";
import { VercelClient, VercelError } from "./vercel-client.js";

/** A Vercel that records each call and answers from `routes`, by method and path prefix. */
function vercel(routes: Record<string, { status?: number; body?: unknown }> = {}) {
  const calls: { call: string; body?: unknown }[] = [];
  const fetchFn = (async (url: string | URL, init: RequestInit = {}) => {
    const { pathname, host } = new URL(String(url));
    const call = `${init.method ?? "GET"} ${host === "api.vercel.com" ? pathname : String(url)}`;
    calls.push({ call, ...(typeof init.body === "string" ? { body: JSON.parse(init.body) } : {}) });
    const route = Object.entries(routes).find(([prefix]) => call.startsWith(prefix))?.[1];
    return new Response(JSON.stringify(route?.body ?? { id: "dpl_1", url: "sol-abc123.vercel.app", readyState: "READY" }), { status: route?.status ?? 200 });
  }) as typeof fetch;
  return { client: new VercelClient(fetchFn), calls };
}

const FILES = [{ file: "index.html", data: Buffer.from("<h1>hola</h1>") }];

describe("VercelClient", () => {
  it("makes a review deployment anyone with the link can open, without touching a domain", async () => {
    const { client, calls } = vercel();
    const result = await client.deploy("token", "team_1", "landing-sol", FILES, { production: false, host: "sol.example.test" });

    expect(result).toEqual({ id: "dpl_1", url: "https://sol-abc123.vercel.app" });
    expect(calls.map(({ call }) => call)).toEqual(["POST /v2/files", "POST /v13/deployments", "PATCH /v9/projects/landing-sol", "GET /v13/deployments/dpl_1"]);
    expect(calls[1]?.body).toEqual({ name: "landing-sol", project: "landing-sol", files: [expect.objectContaining({ file: "index.html", size: 13 })] });
    expect(calls[2]?.body).toEqual({ ssoProtection: null });
  });

  it("puts the functions in the region the product's vercel.json names before deploying, and leaves them alone otherwise", async () => {
    const deploy = async (config: string, routes = {}) => {
      const { client, calls } = vercel(routes);
      await client.deploy("token", "team_1", "landing-sol", [...FILES, { file: "vercel.json", data: Buffer.from(config) }], { production: true });
      return calls.filter(({ call }) => !call.startsWith("POST /v2/files") && !call.startsWith("GET"));
    };
    expect(await deploy('{"regions":["gru1"]}')).toMatchObject([{ call: "PATCH /v9/projects/landing-sol", body: { resourceConfig: { functionDefaultRegions: ["gru1"] } } }, { call: "POST /v13/deployments" }]);
    for (const config of ["{}", "no es json"]) expect((await deploy(config)).map(({ call }) => call)).toEqual(["POST /v13/deployments"]);
    expect((await deploy('{"regions":["gru1"]}', { "PATCH /v9/projects": { status: 404 } })).at(-1)?.call).toBe("POST /v13/deployments");
  });

  it("deploys to production on the host, and accepts a host the project already has", async () => {
    const { client, calls } = vercel({ "POST /v10/projects/landing-sol/domains": { status: 409 } });
    const result = await client.deploy("token", undefined, "landing-sol", FILES, { production: true, host: "sol.example.test" });

    expect(result.url).toBe("https://sol.example.test");
    expect(calls[1]?.body).toMatchObject({ target: "production" });
    expect(calls.map(({ call }) => call)).toContain("GET /v9/projects/landing-sol/domains/sol.example.test");
  });

  it("gives a new project a one-page production deployment before its variables, and none to one that exists", async () => {
    const fresh = vercel();
    await fresh.client.ensureProject("token", "team_1", "estudio-sur", "nextjs");
    await fresh.client.setEnv("token", "team_1", "estudio-sur", [{ key: "DATABASE_URL", value: "postgresql://synthetic", target: "preview" }]);
    expect(fresh.calls.map(({ call }) => call)).toEqual(["POST /v11/projects", "POST /v2/files", "POST /v13/deployments", "PATCH /v9/projects/estudio-sur", "POST /v10/projects/estudio-sur/env"]);
    expect(fresh.calls[2]?.body).toMatchObject({ target: "production", projectSettings: { framework: null }, files: [expect.objectContaining({ file: "index.html" })] });
    expect(fresh.calls[3]?.body).toEqual({ framework: "nextjs" });
    expect(fresh.calls[4]?.body).toEqual([{ key: "DATABASE_URL", value: "postgresql://synthetic", type: "encrypted", target: ["preview"] }]);
    const known = vercel({ "POST /v11/projects": { status: 409 } });
    await known.client.ensureProject("token", undefined, "estudio-sur");
    expect(known.calls.map(({ call }) => call)).toEqual(["POST /v11/projects"]);
  });

  it("puts an earlier production deployment back at the project's hosts", async () => {
    const { client, calls } = vercel({ "GET /v9/projects/landing-sol": { body: { id: "prj_1" } } });
    await client.promote("token", "team_1", "landing-sol", "dpl_0");
    expect(calls.map(({ call }) => call)).toEqual(["GET /v9/projects/landing-sol", "POST /v10/projects/prj_1/promote/dpl_0"]);
  });

  it("deletes a project, and takes one that is already gone as done", async () => {
    const { client, calls } = vercel();
    await client.deleteProject("token", "team_1", "landing-sol");
    expect(calls.map(({ call }) => call)).toEqual(["DELETE /v9/projects/landing-sol"]);
    await expect(vercel({ "DELETE /v9/projects/": { status: 404 } }).client.deleteProject("token", undefined, "landing-sol")).resolves.toBeUndefined();
    await expect(vercel({ "DELETE /v9/projects/": { status: 403 } }).client.deleteProject("token", undefined, "landing-sol")).rejects.toThrow(VercelError);
  });

  it("pauses a project's production site and lets it answer again, by the project's id", async () => {
    const { client, calls } = vercel({ "GET /v9/projects/landing-sol": { body: { id: "prj_1" } } });
    await client.pause("token", "team_1", "landing-sol", true);
    await client.pause("token", "team_1", "landing-sol", false);
    expect(calls.map(({ call }) => call)).toEqual(["GET /v9/projects/landing-sol", "POST /v1/projects/prj_1/pause", "GET /v9/projects/landing-sol", "POST /v1/projects/prj_1/unpause"]);
    await expect(vercel({ "GET /v9/projects/": { status: 404 } }).client.pause("token", undefined, "landing-sol", true)).rejects.toThrow(VercelError);
  });

  it("adds a customer's own domain and says which DNS records it still needs", async () => {
    const waiting = vercel({
      "POST /v10/projects/landing-sol/domains": { body: { verified: false, verification: [{ type: "TXT", domain: "_vercel.sol.example", value: "vc-domain-verify=abc" }] } },
      "GET /v6/domains/sol.example/config": { body: { configuredBy: null, recommendedIPv4: [{ rank: 2, value: ["76.76.21.21"] }, { rank: 1, value: ["216.198.79.1"] }] } },
    });
    expect(await waiting.client.addHost("token", "team_1", "landing-sol", "sol.example")).toEqual({
      host: "sol.example",
      ready: false,
      records: [
        { type: "A", host: "sol.example", value: "216.198.79.1" },
        { type: "TXT", host: "_vercel.sol.example", value: "vc-domain-verify=abc" },
      ],
    });
    expect(waiting.calls[0]?.body).toEqual({ name: "sol.example" });

    const pointed = vercel({
      "POST /v10/projects/landing-sol/domains": { status: 409 },
      "GET /v9/projects/landing-sol/domains/www.sol.example": { body: { verified: true } },
      "GET /v6/domains/www.sol.example/config": { body: { configuredBy: "CNAME", recommendedCNAME: [{ rank: 1, value: "abc.vercel-dns-017.com." }] } },
    });
    expect(await pointed.client.addHost("token", undefined, "landing-sol", "www.sol.example", "sol.example")).toEqual({ host: "www.sol.example", ready: true, records: [{ type: "CNAME", host: "www.sol.example", value: "abc.vercel-dns-017.com" }] });
    expect(pointed.calls[0]?.body).toEqual({ name: "www.sol.example", redirect: "sol.example", redirectStatusCode: 308 });
  });

  it("refuses a host that another project holds", async () => {
    const { client } = vercel({ "POST /v10/projects/landing-sol/domains": { status: 409 }, "GET /v9/projects/landing-sol/domains": { status: 404 } });
    await expect(client.deploy("token", undefined, "landing-sol", FILES, { production: true, host: "sol.example.test" })).rejects.toEqual(new VercelError("conflict", 409));
  });

  it("says whether a site answers from the Internet", async () => {
    expect(await vercel().client.answers("https://sol.example.test")).toBe(true);
    expect(await vercel({ "GET https://sol.example.test": { status: 404 } }).client.answers("https://sol.example.test")).toBe(false);
  });
});
