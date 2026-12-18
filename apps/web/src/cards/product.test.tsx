import type { Card, ProductCard as ProductData } from "@jarvis/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CardActions } from "./actions.js";
import { CardView } from "./Cards.js";
import { comparisonText, formatPrice } from "./ProductCard.js";

const actions: CardActions = {
  registerPlayer: () => () => {},
  reportPlayer: () => {},
  enablePush: async () => ({ ok: true }),
  say: () => {},
  taskAction: () => {},
  issueInvoice: () => true,
};

const render = (card: Card) => renderToStaticMarkup(<CardView card={card} actions={actions} />);

const card: ProductData = {
  kind: "product",
  source: "mercadolibre",
  title: "Auriculares",
  options: [
    {
      title: "Auriculares Uno Negro",
      url: "https://www.mercadolibre.com.ar/p/MLA90000001?pdp_filters=item_id%3AMLA1000000001",
      image: "https://http2.mlstatic.com/D_NQ_NP_1.webp",
      price: 37999,
      currency: "ARS",
      condition: "new",
      variant: "Color: Negro",
      seller: "Tienda Ficticia",
      shipping: "Envío gratis",
      installments: "6 cuotas sin interés",
      verified: true,
      checkedAt: "2026-12-18T15:04:00Z",
      reason: "El más barato nuevo",
    },
    { title: "Auriculares Dos", url: "https://articulo.mercadolibre.com.ar/MLA-1000000002-auriculares-dos-_JM", price: 40, currency: "USD", condition: "used", verified: false, checkedAt: "2026-12-18T15:04:00Z" },
  ],
};

describe("product card", () => {
  it("shows each publication side by side with its photo, price, facts and whether it was verified", () => {
    const html = render(card);
    expect(html).toContain('data-count="2"');
    expect(html).toContain('src="https://http2.mlstatic.com/D_NQ_NP_1.webp"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain(formatPrice(37999));
    expect(html).toContain("Nuevo");
    expect(html).toContain("Envío gratis");
    expect(html).toContain("Vende Tienda Ficticia");
    expect(html).toContain("El más barato nuevo");
    expect(html).toContain("Verificado a las 12:04");
    expect(html).toContain("Según el listado");
    expect(html).toContain('href="https://articulo.mercadolibre.com.ar/MLA-1000000002-auriculares-dos-_JM"');
    expect(html).toContain("Copiar comparación");
  });

  it("writes prices the Argentine way and copies the comparison as plain text with every link", () => {
    expect(formatPrice(37999).replace(/\s/g, " ")).toBe("$ 37.999");
    expect(formatPrice(40, "USD").replace(/\s/g, " ")).toBe("US$ 40");
    expect(formatPrice(12.5).replace(/\s/g, " ")).toBe("$ 12,50");
    const text = comparisonText(card).replace(/\u00a0/g, " ");
    expect(text).toBe(
      [
        "Auriculares",
        "Auriculares Uno Negro — $ 37.999 · Nuevo · Color: Negro · Envío gratis\nEl más barato nuevo\nVerificado a las 12:04: https://www.mercadolibre.com.ar/p/MLA90000001?pdp_filters=item_id%3AMLA1000000001",
        "Auriculares Dos — US$ 40 · Usado\nSegún el listado: https://articulo.mercadolibre.com.ar/MLA-1000000002-auriculares-dos-_JM",
      ].join("\n\n"),
    );
  });
});
