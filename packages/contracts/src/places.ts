/** What a map link needs from a place: coordinates, or else its address or name. */
export interface MapsPlace {
  name?: string;
  address?: string;
  lat?: number;
  lng?: number;
  placeId?: string;
}

export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_METERS = 6_371_008.8;

function coordinate(value: number): string {
  return String(Number(value.toFixed(6)));
}

function target(place: MapsPlace): string | undefined {
  if (place.lat !== undefined && place.lng !== undefined) return `${coordinate(place.lat)},${coordinate(place.lng)}`;
  const words = [place.name, place.address].filter(Boolean).join(", ");
  return words || undefined;
}

/** A Google Maps link that shows the place (Maps URLs, no API key); undefined when there is nothing to search. */
export function mapsSearchUrl(place: MapsPlace): string | undefined {
  const query = target(place);
  if (!query) return undefined;
  const params = new URLSearchParams({ api: "1", query });
  if (place.placeId) params.set("query_place_id", place.placeId);
  return `https://www.google.com/maps/search/?${params}`;
}

/** A Google Maps link with directions to the place from wherever the owner opens it. */
export function mapsDirectionsUrl(place: MapsPlace): string | undefined {
  const destination = target(place);
  if (!destination) return undefined;
  const params = new URLSearchParams({ api: "1", destination });
  if (place.placeId) params.set("destination_place_id", place.placeId);
  return `https://www.google.com/maps/dir/?${params}`;
}

/** Great-circle distance between two points, in meters. */
export function distanceMeters(from: LatLng, to: LatLng): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = radians(to.lat - from.lat);
  const dLng = radians(to.lng - from.lng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}
