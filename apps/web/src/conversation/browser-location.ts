import type { PhoneAnswer, PhoneHandler } from "./session.js";

const TIMEOUT_MS = 12_000;
/** A position the browser already had is fine while it is this young. */
const MAX_AGE_MS = 60_000;

const ERRORS: Record<number, string> = {
  1: "El navegador no tiene permiso para la ubicación: habilitala para este sitio desde el candado de la barra de direcciones y pedímelo de nuevo.",
  2: "El navegador no pudo saber dónde está (sin GPS ni Wi-Fi que lo ubique).",
  3: "El navegador no encontró la ubicación a tiempo.",
};

/** Reads where this browser is once, with the same fields the iPhone app sends. The browser asks the owner the first time. */
export function readBrowserLocation(geolocation: Geolocation): Promise<PhoneAnswer> {
  return new Promise((resolve) => {
    geolocation.getCurrentPosition(
      ({ coords, timestamp }) =>
        resolve({
          ok: true,
          result: {
            latitude: coords.latitude,
            longitude: coords.longitude,
            accuracyMeters: Math.round(coords.accuracy),
            at: new Date(timestamp).toISOString(),
          },
        }),
      (error) => resolve({ ok: false, error: ERRORS[error.code] ?? "El navegador no pudo leer la ubicación." }),
      { enableHighAccuracy: true, timeout: TIMEOUT_MS, maximumAge: MAX_AGE_MS },
    );
  });
}

/**
 * Outside the iPhone app the browser can answer one kind of phone action: where it is, only when
 * JARVIS needs it for something the owner asked from here. Undefined where there is no geolocation.
 */
export function browserLocation(geolocation: Geolocation | undefined = navigator.geolocation): PhoneHandler | undefined {
  if (!geolocation) return undefined;
  return {
    device: "browser",
    kinds: async () => ["location"],
    run: async (action) => (action.kind === "location" ? readBrowserLocation(geolocation) : { ok: false, error: "El navegador solo puede leer la ubicación." }),
  };
}
