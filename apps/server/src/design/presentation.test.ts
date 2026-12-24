import { describe, expect, it } from "vitest";
import { expandFonts } from "./html-fonts.js";
import { browserPath } from "../studio/capture.js";
import { reviewPage } from "./page-review.js";

const slide = (bg: string, body: string) => `<section class="slide" style="min-height:100vh;box-sizing:border-box;padding:7vw;background:${bg};display:flex;flex-direction:column;justify-content:center;">${body}</section>`;

const deck = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<fuentes usar="Sora:400,600,800;Newsreader:400,400i"/>
<style>body{margin:0;font-family:'Newsreader',serif;color:#14213D}h1{font-family:'Sora';font-weight:800;font-size:7vw;line-height:1.02;margin:0 0 2vw}h2{font-family:'Sora';font-weight:600;font-size:4vw;margin:0 0 2vw}p{font-size:2.4vw;max-width:60vw;line-height:1.4}.k{font-family:'Sora';font-weight:800;font-size:12vw;color:#FCA311;line-height:1}</style></head><body>
${slide("#FFFFFF", `<h1>Logística que no se nota</h1><p>Propuesta para Transportes del Sur: menos demoras, más entregas a tiempo.</p>`)}
${slide("#14213D", `<h2 style="color:#fff">El problema hoy</h2><div class="k">23%</div><p style="color:#E5E5E5">de los envíos llega fuera de hora por rutas armadas a mano.</p>`)}
${slide("#F4F1EA", `<h2>Lo que proponemos</h2><p><em>Un tablero único</em> con rutas, choferes y tiempos, y avisos automáticos al cliente.</p>`)}
</body></html>`;

describe.skipIf(!browserPath())("business presentation in a real browser", () => {
  it("embeds the families it asks for and reviews without missing fonts", async () => {
    const { html, notes } = expandFonts(deck);
    expect(notes).toEqual([]);
    const report = await reviewPage({ html, viewport: "computadora", mode: "scroll" });
    expect(report.shots.length).toBeGreaterThan(0);
    expect(report.problems.join(" ")).not.toMatch(/tipograf/i);
  }, 90_000);

  it("warns when the page uses a family that is not loaded", async () => {
    const { html } = expandFonts(deck.replace("Sora:400,600,800;", "").replace("Newsreader:400,400i", "Newsreader:400"));
    const report = await reviewPage({ html, viewport: "computadora", mode: "scroll" });
    expect(report.problems.join(" ")).toMatch(/Sora/);
  }, 90_000);
});
