import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { tableAsTsv, numericColumns } from "./blocks.js";
import { Markdown, parseBlocks, plainText, previewableLinks, settledText, urlLabel } from "./markdown.js";

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

describe("assistant markdown", () => {
  it("shows bold, italics, code and strikethrough instead of the symbols", () => {
    expect(html("Te dejo **dos opciones**, *rápido* y `npm test`, ~~no~~.")).toBe(
      "<p>Te dejo <strong>dos opciones</strong>, <em>rápido</em> y <code>npm test</code>, <s>no</s>.</p>",
    );
    expect(html("**Hoy:** a las *9*")).toBe("<p><strong>Hoy:</strong> a las <em>9</em></p>");
  });

  it("leaves words with underscores, lone asterisks and unfinished marks as they are", () => {
    expect(html("usá chat_id y 5 * 3 * 2")).toBe("<p>usá chat_id y 5 * 3 * 2</p>");
    expect(html("**escribiendo")).toBe("<p>**escribiendo</p>");
  });

  it("builds lists, headings, quotes and code blocks", () => {
    expect(html("## Agenda\n- uno\n- **dos**\n  sigue\n\n1. primero\n2. segundo")).toBe(
      '<p class="md-heading md-h2" role="heading" aria-level="4">Agenda</p><ul><li>uno</li><li><strong>dos</strong> sigue</li></ul><ol start="1"><li>primero</li><li>segundo</li></ol>',
    );
    expect(html("> dijo esto\n\n```\nconst a = 1;\n```")).toContain("<blockquote>dijo esto</blockquote><figure class=\"code-block\">");
    expect(html("```ts\nconst a = 1;\n```")).toContain('<span class="block-title">ts</span>');
    expect(html("una\ndos")).toBe("<p>una<br/>dos</p>");
  });

  it("makes tables and safe links, and never links other schemes", () => {
    expect(parseBlocks("| A | B |\n|---|---|\n| 1 | 2 |")).toEqual([{ kind: "table", header: ["A", "B"], rows: [["1", "2"]] }]);
    expect(html("[la página](https://p.example.test/x) y https://example.test/a.")).toBe(
      '<p><a href="https://p.example.test/x" target="_blank" rel="noopener noreferrer">la página</a> y <a href="https://example.test/a" target="_blank" rel="noopener noreferrer" title="https://example.test/a">example.test/a</a>.</p>',
    );
    expect(html("[clic](javascript:alert)")).toBe("<p>clic</p>");
    expect(html("<img src=x onerror=alert(1)>")).toBe("<p>&lt;img src=x onerror=alert(1)&gt;</p>");
  });

  it("gives a message for a group its own block, whole, with its line breaks and emojis, apart from JARVIS's words", () => {
    const text = "Acá tenés el mensaje para el grupo:\n\n```mensaje Para el grupo del torneo\n¡Hola a todos! 🏆\n\nEl sábado jugamos a las 10.\nTraigan agua 💧\n```\n\n¿Lo querés más corto?";
    const blocks = parseBlocks(text);
    expect(blocks[1]).toEqual({ kind: "deliverable", label: "Para el grupo del torneo", text: "¡Hola a todos! 🏆\n\nEl sábado jugamos a las 10.\nTraigan agua 💧", closed: true });
    expect(html(text)).toContain('<div class="deliverable-text">¡Hola a todos! 🏆\n\nEl sábado jugamos a las 10.\nTraigan agua 💧</div>');
    expect(html(text)).toContain("Compartir");
  });

  it("splits a mail into subject and body, and three alternatives into three blocks", () => {
    expect(parseBlocks("```mail Respuesta a Juan\nAsunto: Turno del jueves\n\nHola Juan,\nconfirmo el jueves.\n```")).toEqual([
      { kind: "mail", label: "Respuesta a Juan", subject: "Turno del jueves", body: "Hola Juan,\nconfirmo el jueves.", closed: true },
    ]);
    const options = "```mensaje Opción 1\nVamos\n```\n```mensaje Opción 2\nDale, vamos\n```\n```mensaje Opción 3\nCuenten conmigo\n```";
    expect(parseBlocks(options).map((block) => block.kind === "deliverable" && block.label)).toEqual(["Opción 1", "Opción 2", "Opción 3"]);
  });

  it("shows a block still being written as such, and keeps a very long text whole", () => {
    expect(parseBlocks("```mensaje\nHola")).toEqual([{ kind: "deliverable", label: "", text: "Hola", closed: false }]);
    expect(html("```mensaje\nHola")).toContain("Escribiendo…");
    const long = "palabra ".repeat(2000).trim();
    expect(parseBlocks(`\`\`\`texto\n${long}\n\`\`\``)[0]).toMatchObject({ text: long });
  });

  it("copies a reply as it reads, without Markdown marks or interface words", () => {
    expect(plainText("**Hola** [la página](https://p.example.test/x)\n\n- uno\n- dos\n\n```mensaje Para Juan\nTe paso el link\n```")).toBe(
      "Hola la página (https://p.example.test/x)\n\n- uno\n- dos\n\nTe paso el link",
    );
  });

  it("keeps code, links and the content the owner asked for when copying the whole reply", () => {
    const code = "def f(x):\n    if x:\n        return 1\n    return 0";
    const link = "https://www.mercadolibre.com.ar/apple-iphone-15/p/MLA27172677?pdp_filters=item_id:MLA1404190013#origin=share";
    expect(plainText(`Así:\n\n\`\`\`python\n${code}\n\`\`\`\n\nMirá ${link} y 2*3*4 = 24.`)).toBe(`Así:\n\n${code}\n\nMirá ${link} y 2*3*4 = 24.`);
    expect(plainText("```markdown\n# Título\n\n**negrita**\n```")).toBe("# Título\n\n**negrita**");
    expect(plainText("```mensaje Para el grupo\nEl sábado *a las 20* 🍻\n  Traigan algo\n```")).toBe("El sábado *a las 20* 🍻\n  Traigan algo");
  });

  it("lines up amounts to the right and copies a table as a spreadsheet pastes it", () => {
    const rows = [["Cancha", "$ 12.000"], ["Pelotas", "$ 8.500"]];
    expect(numericColumns(rows, 2)).toEqual([false, true]);
    expect(tableAsTsv(["Concepto", "Monto"], rows)).toBe("Concepto\tMonto\nCancha\t$ 12.000\nPelotas\t$ 8.500");
    expect(html("| Concepto | Monto |\n|---|---|\n| Cancha | $ 12.000 |")).toContain('<td data-numeric="true">$ 12.000</td>');
  });

  it("shows a long bare link by its site and path, keeping the whole address", () => {
    const url = "https://www.example.test/un/camino/muy/largo/que/no/entra/en/la/pantalla?con=parametros&y=mas";
    expect(urlLabel(url)).toBe("example.test/un/camino/muy/largo/que/no/entra/e…");
    expect(html(url)).toContain(`href="${url.replace(/&/g, "&amp;")}"`);
  });

  it("holds a table line until it settles while the reply streams", () => {
    expect(settledText("Te paso la tabla:\n| A | B |")).toBe("Te paso la tabla:");
    expect(settledText("Te paso la tabla:\n| A | B |\n|--")).toBe("Te paso la tabla:\n| A | B |\n|--");
    expect(settledText("| A | B |\n|---|---|\n| 1 | 2")).toBe("| A | B |\n|---|---|");
    expect(settledText("Listo.")).toBe("Listo.");
  });

  it("picks the first two distinct links JARVIS wrote for previews, never those in code, texts to send or mails", () => {
    expect(previewableLinks("Mirá **[la nota](https://news.example.test/a)** y https://news.example.test/a, también https://b.example.test/x.\n\n- https://c.example.test/")).toEqual([
      "https://news.example.test/a",
      "https://b.example.test/x",
    ]);
    const content = [
      "Usá `https://code.example.test/inline` así:",
      "```bash\ncurl https://code.example.test/block\n```",
      "```mensaje Para Juan\nMirá https://send.example.test/x\n```",
      "```mail Respuesta\nAsunto: Link\n\nhttps://mail.example.test/x\n```",
      "| Sitio |\n|---|\n| https://table.example.test/ |",
      "[falso](javascript:alert(1)) y [relativo](/transferencias)",
    ].join("\n\n");
    expect(previewableLinks(content)).toEqual(["https://table.example.test/"]);
    expect(previewableLinks("Abrí https://jarvis.example.test/proyectos o https://otro.example.test/", "https://jarvis.example.test")).toEqual(["https://otro.example.test/"]);
    expect(previewableLinks("Sin links.")).toEqual([]);
  });

  it("keeps showing old messages as before", () => {
    expect(html("Mañana a las **9** en la cancha.")).toBe("<p>Mañana a las <strong>9</strong> en la cancha.</p>");
  });
});
