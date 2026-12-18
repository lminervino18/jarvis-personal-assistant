import type { ProductCard as ProductData, ProductOption } from "@jarvis/contracts";
import { CopyAction } from "../conversation/blocks.js";
import { formatTime, safeHref } from "../format.js";

const CONDITIONS: Record<NonNullable<ProductOption["condition"]>, string> = { new: "Nuevo", used: "Usado", refurbished: "Reacondicionado" };

/** «$ 37.999» or «US$ 40», the way Argentine shops write prices. */
export function formatPrice(price: number, currency: ProductOption["currency"] = "ARS"): string {
  const digits = Number.isInteger(price) ? 0 : 2;
  return new Intl.NumberFormat("es-AR", { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(price);
}

function checkLine(option: ProductOption): string {
  return option.verified ? `Verificado a las ${formatTime(option.checkedAt)}` : "Según el listado";
}

/** The comparison as plain text, one publication per paragraph, ready to paste in a chat. */
export function comparisonText(card: ProductData): string {
  const options = card.options.map((option) => {
    const facts = [option.price !== undefined ? formatPrice(option.price, option.currency) : "", option.condition ? CONDITIONS[option.condition] : "", option.variant ?? "", option.shipping ?? ""].filter(Boolean);
    return [`${option.title}${facts.length ? ` — ${facts.join(" · ")}` : ""}`, option.reason ?? "", `${checkLine(option)}: ${option.url}`].filter(Boolean).join("\n");
  });
  return [card.title, ...options].filter(Boolean).join("\n\n");
}

function Option({ option }: { option: ProductOption }) {
  const href = safeHref(option.url);
  const tags = [option.condition ? CONDITIONS[option.condition] : undefined, option.shipping].filter((tag): tag is string => Boolean(tag));
  return (
    <li className="product surface">
      {option.image ? <img className="product-image" src={option.image} alt="" width={160} height={160} loading="lazy" decoding="async" /> : <span className="product-image" aria-hidden="true" />}
      {option.price !== undefined && <p className="product-price">{formatPrice(option.price, option.currency)}</p>}
      <h4 className="product-title">{option.title}</h4>
      {tags.length > 0 && (
        <p className="product-tags">
          {tags.map((tag) => (
            <span key={tag} className="product-tag">
              {tag}
            </span>
          ))}
        </p>
      )}
      {option.variant && <p className="product-meta">{option.variant}</p>}
      {option.seller && <p className="product-meta">Vende {option.seller}</p>}
      {option.installments && <p className="product-meta">{option.installments}</p>}
      {option.reason && <p className="product-reason">{option.reason}</p>}
      <p className="product-check" data-verified={option.verified}>
        {checkLine(option)}
      </p>
      {href && (
        <a className="tone-pill block-action product-open" data-tone="orange" href={href} target="_blank" rel="noopener noreferrer">
          Ver publicación
        </a>
      )}
    </li>
  );
}

/** One to four Mercado Libre publications side by side; on a phone they scroll sideways inside the card. */
export function ProductCard({ card }: { card: ProductData }) {
  return (
    <section className="card card-products surface" data-tone="orange" aria-label={card.title ?? "Opciones en Mercado Libre"}>
      <div className="products-head">
        <div>
          <p className="card-kicker">Mercado Libre</p>
          {card.title && <h3 className="card-title">{card.title}</h3>}
        </div>
        <CopyAction text={comparisonText(card)} label="Copiar comparación" />
      </div>
      <ul className="product-row" data-count={card.options.length}>
        {card.options.map((option) => (
          <Option key={option.url} option={option} />
        ))}
      </ul>
    </section>
  );
}
