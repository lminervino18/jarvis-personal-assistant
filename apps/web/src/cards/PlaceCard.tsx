import { mapsDirectionsUrl, mapsSearchUrl, type PlaceCard as PlaceData } from "@jarvis/contracts";
import { CopyAction, ShareAction } from "../conversation/blocks.js";
import { formatDateTime } from "../format.js";
import { formatDistance, metersPerPixel, tilesAround, zoomFor } from "./place-map.js";

/** Wide enough to cover the card on a computer; the map is cropped to the card's width. */
const VIEW_WIDTH = 720;
const VIEW_HEIGHT = 168;
const MIN_RING_PX = 8;

function isOwn(card: PlaceData): boolean {
  return card.source === "iphone" || card.source === "browser";
}

function placeName(card: PlaceData): string {
  return card.name ?? (isOwn(card) ? "Tu ubicación" : card.address ?? "Lugar");
}

function accuracyLine(meters: number): string {
  const amount = meters < 1000 ? `${meters} m` : `${(meters / 1000).toLocaleString("es-AR", { maximumFractionDigits: 1 })} km`;
  return meters > 100 ? `Aproximada (±${amount})` : `Precisión ±${amount}`;
}

function details(card: PlaceData): string[] {
  const lines: string[] = [];
  if (card.distanceMeters !== undefined) lines.push(formatDistance(card.distanceMeters));
  if (card.accuracyMeters !== undefined) lines.push(accuracyLine(card.accuracyMeters));
  if (card.capturedAt) lines.push(`Leída ${formatDateTime(card.capturedAt)}${card.source === "browser" ? " en el navegador" : ""}`);
  return lines;
}

function copyable(card: PlaceData): string {
  if (card.address) return card.address;
  if (card.lat !== undefined && card.lng !== undefined) return `${card.lat.toFixed(6)}, ${card.lng.toFixed(6)}`;
  return card.name ?? "";
}

function MapPreview({ card, href, lat, lng }: { card: PlaceData; href: string; lat: number; lng: number }) {
  const zoom = zoomFor(card.accuracyMeters);
  const tiles = tilesAround(lat, lng, zoom, VIEW_WIDTH, VIEW_HEIGHT);
  const ring = isOwn(card) && card.accuracyMeters ? Math.min(VIEW_HEIGHT, card.accuracyMeters / metersPerPixel(lat, zoom)) : 0;
  return (
    <div className="place-map">
      <a className="place-map-link" href={href} target="_blank" rel="noopener noreferrer" aria-label={`Abrir ${placeName(card)} en Google Maps`}>
        {tiles.map((tile) => (
          <img
            key={`${tile.dx}:${tile.dy}`}
            className="place-tile"
            src={tile.url}
            alt=""
            width={256}
            height={256}
            loading="lazy"
            decoding="async"
            referrerPolicy="strict-origin-when-cross-origin"
            style={{ left: `calc(50% + ${tile.dx}px)`, top: `calc(50% + ${tile.dy}px)` }}
          />
        ))}
        {ring >= MIN_RING_PX && <span className="place-ring" style={{ width: ring * 2, height: ring * 2 }} aria-hidden="true" />}
        <span className="place-marker" data-own={isOwn(card)} aria-hidden="true" />
      </a>
      <a className="place-attribution" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
        © OpenStreetMap
      </a>
    </div>
  );
}

/** A place with a small map, its address and what the owner does with it: open it, get there, copy or share it. */
export function PlaceCard({ card }: { card: PlaceData }) {
  const search = mapsSearchUrl(card);
  const directions = mapsDirectionsUrl(card);
  const name = placeName(card);
  const copy = copyable(card);
  const lines = details(card);
  return (
    <section className="card card-place surface" data-tone={isOwn(card) ? "cyan" : "blue"} aria-label={name}>
      {search && card.lat !== undefined && card.lng !== undefined && <MapPreview card={card} href={search} lat={card.lat} lng={card.lng} />}
      <div className="place-body">
        <p className="card-kicker">{isOwn(card) ? "Ubicación" : "Lugar"}</p>
        <h3 className="card-title">{name}</h3>
        {card.address && card.address !== name && <p className="place-address">{card.address}</p>}
        {lines.length > 0 && <p className="card-meta">{lines.join(" · ")}</p>}
        <div className="place-actions">
          {search && (
            <a className="tone-pill block-action" data-tone="blue" href={search} target="_blank" rel="noopener noreferrer">
              Abrir en Google Maps
            </a>
          )}
          {directions && (
            <a className="tone-pill block-action" data-tone="cyan" href={directions} target="_blank" rel="noopener noreferrer">
              Cómo llegar
            </a>
          )}
          {copy && <CopyAction text={copy} label={card.address ? "Copiar dirección" : "Copiar ubicación"} />}
          {search && <ShareAction content={{ title: name, ...(card.address ? { text: card.address } : {}), url: search }} />}
        </div>
      </div>
    </section>
  );
}
