/** OpenStreetMap's standard tiles: 256 px squares in Web Mercator, free with attribution. */
export const TILE_SIZE = 256;
const TILE_HOST = "https://tile.openstreetmap.org";
const EQUATOR_METERS_PER_PIXEL = 156_543.03392;

export interface MapTile {
  url: string;
  /** Offset of the tile's top-left corner from the marked point, in px. */
  dx: number;
  dy: number;
}

/** A point in world pixels at zoom `zoom`. */
export function worldPixel(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const size = TILE_SIZE * 2 ** zoom;
  const sin = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
  return {
    x: ((lng + 180) / 360) * size,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size,
  };
}

/** Close enough to see the street when the reading is precise, wider the rougher it is. */
export function zoomFor(accuracyMeters?: number): number {
  if (accuracyMeters === undefined || accuracyMeters <= 60) return 16;
  if (accuracyMeters <= 300) return 15;
  if (accuracyMeters <= 1500) return 13;
  return 11;
}

export function metersPerPixel(lat: number, zoom: number): number {
  return (EQUATOR_METERS_PER_PIXEL * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
}

/** The tiles that cover a `width` × `height` view centered on the point, placed relative to it. */
export function tilesAround(lat: number, lng: number, zoom: number, width: number, height: number): MapTile[] {
  const center = worldPixel(lat, lng, zoom);
  const count = 2 ** zoom;
  const left = center.x - width / 2;
  const top = center.y - height / 2;
  const tiles: MapTile[] = [];
  for (let ty = Math.floor(top / TILE_SIZE); ty <= Math.floor((top + height - 1) / TILE_SIZE); ty++) {
    if (ty < 0 || ty >= count) continue;
    for (let tx = Math.floor(left / TILE_SIZE); tx <= Math.floor((left + width - 1) / TILE_SIZE); tx++) {
      const wrapped = ((tx % count) + count) % count;
      tiles.push({ url: `${TILE_HOST}/${zoom}/${wrapped}/${ty}.png`, dx: Math.round(tx * TILE_SIZE - center.x), dy: Math.round(ty * TILE_SIZE - center.y) });
    }
  }
  return tiles;
}

/** «A 350 m» or «A 1,2 km», the way the owner reads distances. */
export function formatDistance(meters: number): string {
  if (meters < 1000) return `A ${Math.max(10, Math.round(meters / 10) * 10)} m`;
  return `A ${(meters / 1000).toLocaleString("es-AR", { maximumFractionDigits: meters < 10_000 ? 1 : 0 })} km`;
}
