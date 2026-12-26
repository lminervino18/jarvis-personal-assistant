import type { Card } from "@jarvis/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CardView } from "./Cards.js";
import { foldVectors } from "./ImageAttachment.js";

const file = (id: string, name: string, mediaType: string): Card => ({ kind: "attachment", attachmentId: `${id}-1111-4111-8111-111111111111`, name, mediaType, size: 2048 });
const png = file("11111111", "flyer.png", "image/png");
const svg = file("22222222", "flyer.svg", "image/svg+xml");
const actions = {} as never;

describe("image attachments", () => {
  it("folds the SVG into the PNG it was made with", () => {
    const folded = foldVectors([png, svg, file("33333333", "otro.svg", "image/svg+xml")]);
    expect(folded).toHaveLength(2);
    expect(folded[0]?.vector?.name).toBe("flyer.svg");
    expect(folded[1]?.card).toMatchObject({ name: "otro.svg" });
  });

  it("shows the image in the chat with a button per format and no link out", () => {
    const vector = foldVectors([png, svg])[0]?.vector;
    const html = renderToStaticMarkup(<CardView card={png} vector={vector} actions={actions} />);
    expect(html).toContain("Descargar PNG");
    expect(html).toContain("Descargar SVG");
    expect(html).not.toContain("_blank");
  });
});

describe("documents", () => {
  it("opens a PDF in the app and offers no link out", () => {
    const html = renderToStaticMarkup(<CardView card={file("44444444", "informe.pdf", "application/pdf")} actions={actions} />);
    expect(html).toContain("Abrir");
    expect(html).not.toContain("_blank");
  });
});
