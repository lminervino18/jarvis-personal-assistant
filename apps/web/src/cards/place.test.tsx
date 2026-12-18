import type { Card } from "@jarvis/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { browserLocation, readBrowserLocation } from "../conversation/browser-location.js";
import type { CardActions } from "./actions.js";
import { CardView } from "./Cards.js";
import { TILE_SIZE, formatDistance, metersPerPixel, tilesAround, worldPixel, zoomFor } from "./place-map.js";

const actions: CardActions = {
  registerPlayer: () => () => {},
  reportPlayer: () => {},
  enablePush: async () => ({ ok: true }),
  say: () => {},
  taskAction: () => {},
  issueInvoice: () => true,
};

const render = (card: Card) => renderToStaticMarkup(<CardView card={card} actions={actions} />);

describe("map tiles", () => {
  it("finds the tile and the pixel where a point falls, like OpenStreetMap", () => {
    const point = worldPixel(-34.6037, -58.3816, 16);
    expect([Math.floor(point.x / TILE_SIZE), Math.floor(point.y / TILE_SIZE)]).toEqual([22139, 39489]);
    expect(worldPixel(0, 0, 0)).toEqual({ x: 128, y: 128 });
  });

  it("covers the view around the point and places every tile relative to the marker", () => {
    const tiles = tilesAround(-34.6037, -58.3816, 16, 720, 168);
    const point = worldPixel(-34.6037, -58.3816, 16);
    expect(tiles.length).toBeGreaterThanOrEqual(4);
    expect(tiles.length).toBeLessThanOrEqual(8);
    for (const tile of tiles) {
      const [, zoom, x, y] = /^https:\/\/tile\.openstreetmap\.org\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(tile.url) ?? [];
      expect(zoom).toBe("16");
      expect(tile.dx).toBe(Math.round(Number(x) * TILE_SIZE - point.x));
      expect(tile.dy).toBe(Math.round(Number(y) * TILE_SIZE - point.y));
    }
    const marker = tiles.find((tile) => tile.dx <= 0 && tile.dx > -TILE_SIZE && tile.dy <= 0 && tile.dy > -TILE_SIZE);
    expect(marker?.url).toBe("https://tile.openstreetmap.org/16/22139/39489.png");
  });

  it("wraps around the date line and opens wider the rougher the reading", () => {
    expect(tilesAround(0, 179.99, 2, 720, 168).some((tile) => tile.url.includes("/2/0/"))).toBe(true);
    expect([zoomFor(10), zoomFor(200), zoomFor(900), zoomFor(5000), zoomFor(undefined)]).toEqual([16, 15, 13, 11, 16]);
    expect(metersPerPixel(0, 0)).toBeCloseTo(156_543.03, 1);
    expect([formatDistance(347), formatDistance(1234), formatDistance(25_400)]).toEqual(["A 350 m", "A 1,2 km", "A 25 km"]);
  });
});

describe("place card", () => {
  it("shows where the owner is on an attributed map with exact Google Maps links", () => {
    const html = render({ kind: "place", lat: -34.6037, lng: -58.3816, address: "Av. Corrientes 1234, CABA", accuracyMeters: 12, capturedAt: "2026-12-18T15:04:00Z", source: "iphone" });
    expect(html).toContain("Tu ubicación");
    expect(html).toContain("Av. Corrientes 1234, CABA");
    expect(html).toContain("Precisión ±12 m");
    expect(html).toContain('src="https://tile.openstreetmap.org/16/22139/39489.png"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain("© OpenStreetMap");
    expect(html).toContain('href="https://www.google.com/maps/search/?api=1&amp;query=-34.6037%2C-58.3816"');
    expect(html).toContain('href="https://www.google.com/maps/dir/?api=1&amp;destination=-34.6037%2C-58.3816"');
    expect(html).toContain("Copiar dirección");
    expect(html).toContain("Compartir");
  });

  it("says a rough reading is approximate and shows a place without coordinates with no map", () => {
    expect(render({ kind: "place", lat: -34.6, lng: -58.4, accuracyMeters: 1800, source: "browser" })).toContain("Aproximada (±1,8 km)");
    const found = render({ kind: "place", name: "Café Tortoni", address: "Av. de Mayo 825, CABA", distanceMeters: 1081, source: "search" });
    expect(found).not.toContain("tile.openstreetmap.org");
    expect(found).toContain("A 1,1 km");
    expect(found).toContain('href="https://www.google.com/maps/search/?api=1&amp;query=Caf%C3%A9+Tortoni%2C+Av.+de+Mayo+825%2C+CABA"');
  });
});

describe("browser location", () => {
  const geolocation = (outcome: { coords?: Partial<GeolocationCoordinates>; code?: number }) =>
    ({
      getCurrentPosition: (done: PositionCallback, failed: PositionErrorCallback, options: PositionOptions) => {
        expect(options).toMatchObject({ enableHighAccuracy: true, maximumAge: 60_000 });
        if (outcome.coords) done({ coords: outcome.coords, timestamp: Date.parse("2026-12-18T15:04:00Z") } as GeolocationPosition);
        else failed({ code: outcome.code } as GeolocationPositionError);
      },
    }) as unknown as Geolocation;

  it("answers with the same fields the iPhone sends", async () => {
    expect(await readBrowserLocation(geolocation({ coords: { latitude: -34.6, longitude: -58.4, accuracy: 35.6 } }))).toEqual({
      ok: true,
      result: { latitude: -34.6, longitude: -58.4, accuracyMeters: 36, at: "2026-12-18T15:04:00.000Z" },
    });
  });

  it("says how to allow it when the owner refused, and only offers the location", async () => {
    expect(await readBrowserLocation(geolocation({ code: 1 }))).toMatchObject({ ok: false, error: expect.stringContaining("candado") });
    const handler = browserLocation(geolocation({ code: 3 }));
    expect(handler?.device).toBe("browser");
    expect(await handler?.kinds()).toEqual(["location"]);
    expect(await handler?.run({ id: "a", kind: "alarm", payload: {} })).toMatchObject({ ok: false });
    expect(browserLocation(undefined)).toBeUndefined();
  });
});
