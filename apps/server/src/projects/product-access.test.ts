import { describe, expect, it } from "vitest";
import { AccessError, ProductAccess } from "./product-access.js";

const PERSON = { email: "paula@example.test", name: "Paula Ejemplo", role: "editor" as const };

function setup(answer: () => Response, key: string | undefined = "synthetic-access-key") {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return answer();
  }) as typeof fetch;
  return { calls, access: new ProductAccess({ accessKey: () => key }, fetchFn) };
}

describe("asking a product for an access link", () => {
  it("calls the product's own route with its key and returns the link it gives", async () => {
    const { access, calls } = setup(() => Response.json({ url: "https://estudio.example.test/admin/reset/synthetic-token" }));
    expect(await access.invite("estudio-sur", "https://estudio.example.test/obras", PERSON)).toBe("https://estudio.example.test/admin/reset/synthetic-token");
    expect(calls[0]?.url).toBe("https://estudio.example.test/api/ovante/invitar");
    expect(calls[0]?.init?.headers).toMatchObject({ "x-ovante-key": "synthetic-access-key" });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual(PERSON);
  });

  it("refuses a link to somewhere else, a product without a panel and one that says no", async () => {
    const elsewhere = setup(() => Response.json({ url: "https://otro.example.test/admin/reset/x" }));
    await expect(elsewhere.access.invite("estudio-sur", "https://estudio.example.test", PERSON)).rejects.toThrow(AccessError);
    const bare = setup(() => Response.json({}), "");
    await expect(bare.access.invite("estudio-sur", "https://estudio.example.test", PERSON)).rejects.toThrow(/no tiene panel/);
    expect(bare.calls).toHaveLength(0);
    const refused = setup(() => new Response("{}", { status: 401 }));
    await expect(refused.access.invite("estudio-sur", "https://estudio.example.test", PERSON)).rejects.toThrow(/401/);
  });

  it("passes on what the product's panel holds, and says why when there is nothing to pass", async () => {
    const content = { exportedAt: "2026-12-28T12:00:00.000Z", collections: { obras: [{ id: 1, titulo: "Casa de patio" }] } };
    const { access, calls } = setup(() => Response.json(content));
    expect(JSON.parse((await access.export("estudio-sur", "https://estudio.example.test/obras")).toString("utf8"))).toEqual(content);
    expect(calls[0]?.url).toBe("https://estudio.example.test/api/ovante/exportar");
    expect(calls[0]?.init?.headers).toMatchObject({ "x-ovante-key": "synthetic-access-key" });
    await expect(setup(() => new Response("no", { status: 404 })).access.export("estudio-sur", "https://estudio.example.test")).rejects.toThrow(/antes de que existiera la exportación/);
    await expect(setup(() => new Response("<html>")).access.export("estudio-sur", "https://estudio.example.test")).rejects.toThrow(/no es una exportación/);
    await expect(setup(() => Response.json({}), "").access.export("estudio-sur", "https://estudio.example.test")).rejects.toThrow(/no tiene panel/);
  });
});
