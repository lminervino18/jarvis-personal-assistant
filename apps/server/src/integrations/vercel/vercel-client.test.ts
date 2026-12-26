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

  it("deploys to production on the host, and accepts a host the project already has", async () => {
    const { client, calls } = vercel({ "POST /v10/projects/landing-sol/domains": { status: 409 } });
    const result = await client.deploy("token", undefined, "landing-sol", FILES, { production: true, host: "sol.example.test" });

    expect(result.url).toBe("https://sol.example.test");
    expect(calls[1]?.body).toMatchObject({ target: "production" });
    expect(calls.map(({ call }) => call)).toContain("GET /v9/projects/landing-sol/domains/sol.example.test");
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
