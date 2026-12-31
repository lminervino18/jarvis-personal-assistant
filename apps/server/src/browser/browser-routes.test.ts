import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { RouteHelpers } from "../app.js";
import { registerBrowserRoutes } from "./browser-routes.js";
import { LoginStore } from "./login-store.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(owner = true) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-login-routes-"));
  dirs.push(dir);
  const store = new LoginStore(dir);
  const app = Fastify();
  registerBrowserRoutes(app, { requireOwner: () => owner } as unknown as RouteHelpers, store);
  const login = store.create({ site: "argenprop.com", url: "https://www.argenprop.com/login", reason: "x" }, new Date("2026-12-31T15:00:00Z"));
  return { app, store, login };
}

describe("login routes", () => {
  it("opens the request, serves the picture and takes the owner's events", async () => {
    const { app, store, login } = setup();
    expect((await app.inject({ url: `/api/browser/logins/${login.id}/frame` })).statusCode).toBe(204);
    expect((await app.inject({ method: "POST", url: `/api/browser/logins/${login.id}/events`, payload: { type: "done" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: `/api/browser/logins/${login.id}/open` })).json()).toEqual({ status: "open" });
    store.writeFrame(login.id, Buffer.from("jpeg"));
    const frame = await app.inject({ url: `/api/browser/logins/${login.id}/frame` });
    expect(frame.headers["content-type"]).toBe("image/jpeg");
    const sent = await app.inject({ method: "POST", url: `/api/browser/logins/${login.id}/events`, payload: { type: "click", x: 0.1, y: 0.2 } });
    expect(sent.statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: `/api/browser/logins/${login.id}/events`, payload: { type: "click", x: 4, y: 0 } })).statusCode).toBe(400);
    expect(store.readEvents(login.id, 0).events).toEqual([{ type: "click", x: 0.1, y: 0.2 }]);
  });

  it("answers only the owner and only for real requests", async () => {
    const { app, login } = setup(false);
    expect((await app.inject({ url: `/api/browser/logins/${login.id}` })).statusCode).toBe(401);
    const owner = setup();
    expect((await owner.app.inject({ url: `/api/browser/logins/${"0".repeat(24)}` })).statusCode).toBe(404);
    expect((await owner.app.inject({ url: "/api/browser/logins/nope" })).statusCode).toBe(404);
  });
});
