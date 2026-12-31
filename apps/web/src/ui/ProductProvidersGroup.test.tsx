import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProductProvidersGroup } from "./ProductProvidersGroup.js";

describe("ProductProvidersGroup", () => {
  it("offers to connect each account that is missing", () => {
    const html = renderToStaticMarkup(<ProductProvidersGroup initial={{ available: true, neon: null, r2: null }} />);
    expect(html).toContain("Conectar Neon");
    expect(html).toContain("Conectar Cloudflare R2");
    expect(html).toContain("Conectar Resend");
    expect(html).toContain("Conectar Google");
    expect(html.match(/Sin conectar/g)).toHaveLength(4);
  });

  it("shows a connected account by its name and never a field with its key", () => {
    const html = renderToStaticMarkup(<ProductProvidersGroup initial={{ available: true, neon: "org-ovante-1", r2: null }} />);
    expect(html).toContain("La base de datos de cada producto · org-ovante-1");
    expect(html).toContain("Desconectar Neon");
    expect(html).not.toContain("<input");
  });

  it("says so when the server cannot keep keys", () => {
    expect(renderToStaticMarkup(<ProductProvidersGroup initial={{ available: false, neon: null, r2: null }} />)).toContain("no tiene activado el cifrado");
  });
});
