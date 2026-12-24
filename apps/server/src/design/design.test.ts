import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { browserPath } from "../studio/capture.js";
import { DEVICE_KINDS, expandDevices } from "./devices.js";
import { embedReferences, imageRefs } from "./embed.js";
import { reviewPage } from "./page-review.js";
import { DesignReviewQueue } from "./review-queue.js";
import { runReview } from "./review-run.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe("devices", () => {
  it("draws every device in a named tone or in the color the request brings", () => {
    for (const kind of DEVICE_KINDS) {
      const named = expandDevices(`<device tipo="${kind}" x="10" y="20" ancho="300" tono="plata">hola</device>`, { standalone: false });
      expect(named).toContain("<g transform=\"translate(10 20)");
      const custom = expandDevices(`<device tipo="${kind}" ancho="300" tono="#3A7D6B" direccion="mi-sitio.com"/>`, { standalone: true });
      expect(custom).toContain("#3A7D6B");
      expect(custom).toContain("<svg");
    }
  });

  it("puts the address in the browser window and nothing from a fixed brand", () => {
    const browser = expandDevices('<device tipo="navegador" direccion="mi-sitio.com"/>', { standalone: false });
    expect(browser).toContain("mi-sitio.com");
    expect(browser).not.toMatch(/ovante/i);
  });
});

describe("embedded photos", () => {
  const id = "0a1b2c3d-0000-4000-8000-0123456789ab";

  it("finds the references and replaces them with the photo", () => {
    const svg = `<image href="attach:${id}"/><image xlink:href='transfer:${id}'/>`;
    expect(imageRefs(svg)).toEqual([{ kind: "attach", id }, { kind: "transfer", id }]);
    const out = embedReferences(svg, new Map([[`attach:${id}`, { mediaType: "image/png" as const, data: Buffer.from("hi") }]]));
    expect(out).toContain('href="data:image/png;base64,aGk="');
    expect(out).toContain(`transfer:${id}`);
  });
});

describe("review queue", () => {
  const now = new Date("2026-12-24T12:00:00Z");

  it("hands a review to the worker once, keeps its screenshots on disk and forgets them when discarded", () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-review-"));
    dirs.push(dir);
    const queue = new DesignReviewQueue(openMigratedDatabase(":memory:"), dir);
    const id = queue.enqueue({ html: "<p>hola</p>", viewports: ["celular"], mode: "scroll" }, now);
    expect(queue.outcome(id)).toEqual({ status: "pending" });
    expect(queue.claimNext(now)).toMatchObject({ id, viewports: ["celular"] });
    expect(queue.claimNext(now)).toBeUndefined();
    queue.complete(id, [{ viewport: "celular", problems: ["texto cortado"], shots: [{ label: "inicio", png: Buffer.from("png") }] }], now);
    const done = queue.outcome(id);
    expect(done).toMatchObject({ status: "done", views: [{ viewport: "celular", problems: ["texto cortado"] }] });
    queue.discard(id);
    expect(queue.outcome(id)).toBeUndefined();
  });

  it("does not leave screenshots behind when the owner of a review gave up", () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-review-"));
    dirs.push(dir);
    const queue = new DesignReviewQueue(openMigratedDatabase(":memory:"), dir);
    const id = queue.enqueue({ html: "<p>hola</p>", viewports: ["celular"], mode: "scroll" }, now);
    queue.claimNext(now);
    queue.discard(id);
    queue.complete(id, [{ viewport: "celular", problems: [], shots: [{ label: "inicio", png: Buffer.from("png") }] }], now);
    expect(existsSync(join(dir, id))).toBe(false);
  });

  it("takes back a review whose worker died and reports a failure in words", () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-review-"));
    dirs.push(dir);
    const queue = new DesignReviewQueue(openMigratedDatabase(":memory:"), dir);
    const id = queue.enqueue({ html: "<p>hola</p>", viewports: ["computadora"], mode: "slides" }, now);
    queue.claimNext(now);
    expect(queue.claimNext(new Date(now.getTime() + 120_000))).toMatchObject({ id });
    queue.fail(id, "sin navegador", now);
    expect(queue.outcome(id)).toEqual({ status: "failed", error: "sin navegador" });
  });
});

const browser = browserPath();

describe.skipIf(!browser)("page review with a real browser", () => {
  const html = `<!doctype html><html><body style="margin:0"><section style="height:100vh;background:#123;color:#fff;font:40px sans-serif">Hola</section><section style="height:100vh;width:2000px">Ancha</section></body></html>`;

  it("takes screenshots and finds a horizontal scroll", async () => {
    const report = await reviewPage({ html, viewport: "celular", mode: "scroll" });
    expect(report.shots.length).toBeGreaterThanOrEqual(2);
    expect(report.problems.join(" ")).toContain("scroll horizontal");
  }, 60_000);

  it("runs a queued review end to end", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-review-"));
    dirs.push(dir);
    const queue = new DesignReviewQueue(openMigratedDatabase(":memory:"), dir);
    const id = queue.enqueue({ html, viewports: ["celular", "computadora"], mode: "scroll" }, now());
    await runReview(queue, queue.claimNext(now())!);
    expect(queue.outcome(id)).toMatchObject({ status: "done", views: [{ viewport: "celular" }, { viewport: "computadora" }] });
  }, 90_000);
});

function now(): Date {
  return new Date();
}
