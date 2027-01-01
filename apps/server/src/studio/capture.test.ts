import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Capture, DeviceLayer, StudioPlan } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import { CaptureError, browserPath, recordCaptures } from "./capture.js";
import { DemoApps } from "./demo/server.js";
import { planIssues } from "./plan.js";
import { reviewVideo, reviewWithRetry } from "./review.js";
import { padelPlan, pizzeriaPlan } from "./studio-samples.js";

const exec = async () => ({ stdout: "", stderr: "" });
const dir = () => mkdtempSync(join(tmpdir(), "capture-test-"));

describe("demo apps", () => {
  it("share live state between the customer app and the merchant panel", async () => {
    const demo = new DemoApps();
    const base = await demo.start();
    try {
      const page = await fetch(`${base}${demo.pathOf("pizzeria-cliente")}`);
      expect(await page.text()).toContain("Pizzería Ejemplo");
      const sent = await fetch(`${base}/pizzeria/api/order`, { method: "POST", body: JSON.stringify({ customer: "Ana", items: [{ name: "Muzzarella", qty: 2, price: 9800 }] }) });
      const order = (await sent.json()) as { id: number; total: number; status: string };
      expect(order).toMatchObject({ id: 1025, total: 19600, status: "new" });
      await fetch(`${base}/pizzeria/api/order/${order.id}`, { method: "POST", body: JSON.stringify({ status: "oven" }) });
      expect(((await (await fetch(`${base}/pizzeria/api/orders`)).json()) as { status: string }[])[0]!.status).toBe("oven");
      const taken = await fetch(`${base}/padel/api/book`, { method: "POST", body: JSON.stringify({ court: 1, hour: "18:00", day: 0 }) });
      expect(taken.status).toBe(409);
      const free = await fetch(`${base}/padel/api/book`, { method: "POST", body: JSON.stringify({ court: 2, hour: "20:00", day: 0, player: "Vos" }) });
      expect(free.status).toBe(200);
      demo.reset();
      expect(await (await fetch(`${base}/pizzeria/api/orders`)).json()).toEqual([]);
    } finally {
      await demo.stop();
    }
  });

  it("listens on loopback only", async () => {
    const demo = new DemoApps();
    expect(await demo.start()).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    await demo.stop();
  });
});

describe("recording policy", () => {
  const spec = (url: string) => Capture.parse({ id: "web", source: { url }, viewport: "desktop", durationMs: 3000 });
  const deps = (allowed: string[]) => ({ exec, dir: dir(), allowedUrls: allowed, executablePath: process.execPath });

  it("refuses an address the owner did not name, a private one and a non-web one", async () => {
    await expect(recordCaptures([spec("https://example.com/app")], deps([]))).rejects.toThrow(/nombró/);
    await expect(recordCaptures([spec("https://example.com/app")], deps(["https://otro.com"]))).rejects.toThrow(CaptureError);
    await expect(recordCaptures([spec("http://127.0.0.1:8080/")], deps(["http://127.0.0.1:8080/"]))).rejects.toThrow(/pública/);
    await expect(recordCaptures([spec("http://169.254.169.254/latest")], deps(["http://169.254.169.254/latest"]))).rejects.toThrow(/pública/);
  });

  it("needs a browser", async () => {
    expect(browserPath({ CAPTURE_BROWSER: "/nope" } as NodeJS.ProcessEnv) ?? "none").toBeTypeOf("string");
    await expect(recordCaptures([Capture.parse({ id: "a", source: { demo: "padel-admin" }, viewport: "desktop", durationMs: 2000 })], { exec, dir: dir(), allowedUrls: [], executablePath: "" })).rejects.toThrow(/navegador/);
  });
});

describe("plans with devices and captures", () => {
  it("parses a device layer with defaults and a capture with its steps", () => {
    const layer = DeviceLayer.parse({ id: "celu", type: "device", device: "iphone", w: 44, screen: "capture:cliente" });
    expect(layer).toMatchObject({ tone: "carbon", shadow: true, statusBar: true, startFromMs: 0, notifications: [] });
    const capture = Capture.parse({ id: "c", source: { demo: "pizzeria-cliente" }, viewport: "phone", durationMs: 9000, steps: [{ do: "click", text: "Agregar" }, { do: "fill", label: "Tu nombre", value: "Ana" }] });
    expect(capture.steps[0]).toMatchObject({ nth: 0 });
    expect(Capture.safeParse({ id: "c", source: { demo: "x" }, viewport: "phone", durationMs: 9000 }).success).toBe(false);
    expect(Capture.safeParse({ id: "c", source: { demo: "padel-admin" }, viewport: "desktop", durationMs: 90_000 }).success).toBe(false);
  });

  it("accepts both sample ads and renders without errors", () => {
    for (const plan of [pizzeriaPlan(), padelPlan()]) {
      expect(planIssues(plan).errors).toEqual([]);
      expect(plan.scenes.reduce((sum, scene) => sum + scene.durationMs, 0)).toBeGreaterThan(24_000);
    }
  });

  it("rejects a screen that points to a recording the plan does not have, and a page nobody named", () => {
    const plan = pizzeriaPlan();
    const broken = StudioPlan.parse({ ...plan, captures: plan.captures.filter((capture) => capture.id !== "panel") });
    expect(planIssues(broken).errors.join(" ")).toContain("capture:panel");
    const outside = StudioPlan.parse({ ...plan, captures: [{ id: "web", source: { url: "https://example.com/" }, viewport: "desktop", durationMs: 4000, steps: [] }, ...plan.captures] });
    expect(planIssues(outside, undefined, { request: "x", reviewFirst: false, attachmentIds: [], useBrand: true, apps: [] }).errors.join(" ")).toContain("no nombró");
    expect(planIssues(outside, undefined, { request: "x", reviewFirst: false, attachmentIds: [], useBrand: true, apps: [{ name: "Mi app", url: "https://example.com/inicio" }] }).errors.join(" ")).not.toContain("no nombró");
  });
});

describe("visual review", () => {
  it("sends the frames and reads what is wrong", async () => {
    const frame = join(dir(), "f.jpg");
    writeFileSync(frame, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    let seen = 0;
    const verdict = await reviewVideo(
      { complete: async (request) => ((seen = request.files?.length ?? 0), 'Claro: {"ok": false, "issues": [{"scene": "cliente", "problem": "el título tapa el celular", "fix": "subir el título"}]}') },
      { frames: [{ sceneId: "cliente", atMs: 2000, path: frame }], plan: pizzeriaPlan(), signal: new AbortController().signal },
    );
    expect(seen).toBe(1);
    expect(verdict.ok).toBe(false);
    expect(verdict.issues[0]).toMatchObject({ scene: "cliente", problem: "el título tapa el celular" });
    const good = await reviewVideo({ complete: async () => '{"answers": {"g1": "si"}, "issues": []}' }, { frames: [{ sceneId: "cliente", atMs: 1, path: frame }], plan: pizzeriaPlan(), signal: new AbortController().signal });
    expect(good).toEqual({ ok: true, score: 100, scores: { gancho: 10 }, issues: [] });
  });

  it("asks again once when the first answer is not a verdict", async () => {
    let calls = 0;
    const input = { frames: [], plan: pizzeriaPlan(), signal: new AbortController().signal };
    expect(await reviewWithRetry({ complete: async () => ((calls += 1) === 1 ? "no puedo" : '{"answers": {"g1": "si"}, "issues": []}') }, input)).toEqual({ ok: true, score: 100, scores: { gancho: 10 }, issues: [] });
    calls = 0;
    await expect(reviewWithRetry({ complete: async () => ((calls += 1), "no puedo") }, input)).rejects.toThrow();
    expect(calls).toBe(2);
  });
});

const browser = browserPath();
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
describe.skipIf(!browser || !hasFfmpeg)("real recording", () => {
  it("records a phone and a computer at the same time and the order shows up on both", async () => {
    const out = dir();
    const files = await recordCaptures(
      [
        Capture.parse({ id: "cliente", source: { demo: "pizzeria-cliente" }, viewport: "phone", durationMs: 9000, steps: [{ do: "click", text: "Agregar" }, { do: "click", text: "Ver pedido" }, { do: "click", text: "Confirmar pedido" }] }),
        Capture.parse({ id: "panel", source: { demo: "pizzeria-panel" }, viewport: "desktop", durationMs: 9000, steps: [{ do: "click", text: "Pasar al horno" }] }),
      ],
      { dir: out, allowedUrls: [], exec: async (command, args) => ((await import("node:child_process")).execFileSync(command, args), { stdout: "", stderr: "" }) },
    );
    expect(Object.keys(files).sort()).toEqual(["cliente", "panel"]);
  }, 90_000);

  it("does not trust a host that merely looks like loopback and resolves to a private address", async () => {
    const trap = Capture.parse({ id: "t", source: { url: "http://127.0.0.1.example.com/" }, viewport: "desktop", durationMs: 3000 });
    await expect(recordCaptures([trap], { dir: dir(), allowedUrls: ["http://127.0.0.1.example.com/"], exec, resolve: async () => ["127.0.0.1"] })).rejects.toThrow(/no pude abrir/);
  }, 60_000);

  it("explains which step failed when the text is not on screen", async () => {
    await expect(
      recordCaptures([Capture.parse({ id: "x", source: { demo: "padel-reservas" }, viewport: "phone", durationMs: 4000, steps: [{ do: "click", text: "Botón que no existe" }] })], { dir: dir(), allowedUrls: [], exec }),
    ).rejects.toThrow(/captura «x», paso 1 \(click\)/);
  }, 60_000);
});
