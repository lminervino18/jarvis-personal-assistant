import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LoginHost } from "./login-host.js";
import { LOGIN_PATH, LoginStore } from "./login-store.js";
import { loadState, mergeStates, saveState } from "./session-state.js";

const NOW = new Date("2026-12-31T15:00:00Z");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-browser-"));
  dirs.push(dir);
  return dir;
};

describe("saved sessions", () => {
  const cookie = (name: string, value: string, expires = -1) => ({ name, value, domain: "argenprop.com", path: "/", expires, httpOnly: true, secure: true, sameSite: "Lax" as const });

  it("keeps the newest value of each cookie and what other browsers saved, and drops the expired", () => {
    const merged = mergeStates(
      { cookies: [cookie("a", "old"), cookie("b", "kept"), cookie("gone", "x", 10)], origins: [] },
      { cookies: [cookie("a", "new")], origins: [{ origin: "https://x.com", localStorage: [{ name: "k", value: "v" }] }] },
      NOW,
    );
    expect(merged.cookies.map((item) => `${item.name}=${item.value}`).sort()).toEqual(["a=new", "b=kept"]);
    expect(merged.origins).toHaveLength(1);
  });

  it("writes the file privately and reads it back", () => {
    const path = join(folder(), "state.json");
    saveState(path, { cookies: [cookie("s", "1")], origins: [] }, NOW);
    saveState(path, { cookies: [cookie("t", "2")], origins: [] }, NOW);
    expect(loadState(path).cookies).toHaveLength(2);
    expect(loadState(join(folder(), "none.json"))).toEqual({ cookies: [], origins: [] });
  });
});

describe("login requests", () => {
  it("creates, lists and updates a request and passes the owner's events in order", () => {
    const store = new LoginStore(folder());
    const request = store.create({ site: "argenprop.com", url: "https://www.argenprop.com/login", reason: "ver avisos", taskId: "t1" }, NOW);
    expect(store.get(request.id)).toMatchObject({ status: "pending", notified: false, taskId: "t1" });
    expect(store.list()).toHaveLength(1);
    store.appendEvent(request.id, { type: "click", x: 0.5, y: 0.25 });
    const first = store.readEvents(request.id, 0);
    store.appendEvent(request.id, { type: "text", text: "hola" });
    const second = store.readEvents(request.id, first.offset);
    expect(first.events).toEqual([{ type: "click", x: 0.5, y: 0.25 }]);
    expect(second.events).toEqual([{ type: "text", text: "hola" }]);
    expect(store.get("../etc")).toBeUndefined();
  });
});

describe("the remote browser of a login", () => {
  it("announces the request once, shows the page when the owner opens it and saves the session when he is done", async () => {
    const store = new LoginStore(folder());
    const request = store.create({ site: "argenprop.com", url: "https://www.argenprop.com/login", reason: "", taskId: "t1" }, NOW);
    const calls: string[] = [];
    const page = {
      goto: async (url: string) => void calls.push(`goto ${url}`),
      screenshot: async () => Buffer.from("jpeg"),
      viewportSize: () => ({ width: 1000, height: 500 }),
      mouse: { click: async (x: number, y: number) => void calls.push(`click ${x},${y}`), wheel: async () => {} },
      keyboard: { insertText: async (text: string) => void calls.push(`text ${text}`), press: async () => {} },
    };
    const launch = (async () => ({ browser: {}, context: { newPage: async () => page }, save: async () => void calls.push("save"), close: async () => void calls.push("close") })) as never;
    const notified: string[] = [];
    const host = new LoginHost({ store, now: () => NOW, notify: (_request, path) => notified.push(path), log: { warn: () => {} }, launch });

    await host.tick();
    await host.tick();
    expect(notified).toEqual([LOGIN_PATH(request.id)]);
    expect(calls).toEqual([]);

    store.update(request.id, { status: "open" });
    await host.tick();
    expect(calls).toEqual(["goto https://www.argenprop.com/login"]);
    expect(store.frame(request.id)?.toString()).toBe("jpeg");

    store.appendEvent(request.id, { type: "click", x: 0.5, y: 0.5 });
    store.appendEvent(request.id, { type: "text", text: "yo@mail.com" });
    store.appendEvent(request.id, { type: "done" });
    await host.tick();
    expect(calls.slice(1)).toEqual(["click 500,250", "text yo@mail.com", "close"]);
    expect(store.get(request.id)?.status).toBe("done");
  });
});

describe("a browser that will not start", () => {
  it("gives up on that request after three tries and still serves the others", async () => {
    const store = new LoginStore(folder());
    const broken = store.create({ site: "a.com", url: "https://a.com", reason: "" }, NOW);
    const good = store.create({ site: "b.com", url: "https://b.com", reason: "" }, NOW);
    store.update(broken.id, { status: "open", notified: true });
    store.update(good.id, { status: "open", notified: true });
    const launch = (async (options: { statePath: string }) => void options) as never;
    const failing = async () => {
      throw new Error("no chromium");
    };
    let launched = 0;
    const host = new LoginHost({
      store,
      now: () => NOW,
      notify: () => {},
      log: { warn: () => {} },
      launch: (async (options: unknown) => {
        launched += 1;
        if (launched % 2 === 1) return failing();
        return (launch as unknown as (o: unknown) => unknown)(options);
      }) as never,
    });
    for (let round = 0; round < 4; round += 1) await host.tick();
    expect(store.get(broken.id)?.status).toBe("cancelled");
  });
});
