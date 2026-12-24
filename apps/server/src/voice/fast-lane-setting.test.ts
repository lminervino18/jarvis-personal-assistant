import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { FastLaneSetting, registerFastLaneRoutes } from "./fast-lane-setting.js";

describe("fast lane setting", () => {
  it("starts from the default, keeps what the owner chose and survives a restart", () => {
    const path = join(mkdtempSync(join(tmpdir(), "fast-lane-")), "setting.json");
    const first = new FastLaneSetting(path, false);
    expect(first.enabled).toBe(false);
    first.set(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ enabled: true });
    expect(new FastLaneSetting(path, false).enabled).toBe(true);
    first.set(false);
    expect(new FastLaneSetting(path, true).enabled).toBe(false);
  });

  it("ignores a damaged file", () => {
    expect(new FastLaneSetting("/nonexistent/setting.json", true).enabled).toBe(true);
  });
});

describe("fast lane routes", () => {
  async function app(owner: boolean, setting: FastLaneSetting | undefined) {
    const instance = Fastify();
    registerFastLaneRoutes(instance, { requireOwner: () => owner } as never, setting);
    await instance.ready();
    return instance;
  }
  const fresh = () => new FastLaneSetting(join(mkdtempSync(join(tmpdir(), "fast-lane-")), "s.json"), false);

  it("refuses anyone who is not the owner", async () => {
    const instance = await app(false, fresh());
    expect((await instance.inject({ method: "GET", url: "/api/voice/fast-lane" })).statusCode).toBe(401);
    expect((await instance.inject({ method: "PUT", url: "/api/voice/fast-lane", payload: { enabled: true } })).statusCode).toBe(401);
  });

  it("switches it and keeps the choice", async () => {
    const setting = fresh();
    const instance = await app(true, setting);
    const put = await instance.inject({ method: "PUT", url: "/api/voice/fast-lane", payload: { enabled: true } });
    expect(put.json()).toEqual({ available: true, enabled: true });
    expect(setting.enabled).toBe(true);
    expect((await instance.inject({ method: "GET", url: "/api/voice/fast-lane" })).json()).toEqual({ available: true, enabled: true });
  });

  it("rejects a bad body and says when there is no Groq key", async () => {
    const instance = await app(true, fresh());
    expect((await instance.inject({ method: "PUT", url: "/api/voice/fast-lane", payload: { enabled: "x" } })).statusCode).toBe(400);
    const without = await app(true, undefined);
    expect((await without.inject({ method: "GET", url: "/api/voice/fast-lane" })).json()).toEqual({ available: false, enabled: false });
    expect((await without.inject({ method: "PUT", url: "/api/voice/fast-lane", payload: { enabled: true } })).statusCode).toBe(409);
  });
});
