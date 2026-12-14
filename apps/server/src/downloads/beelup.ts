import { decodeEntities } from "../integrations/google/text.js";

export const BEELUP_CAMERAS = ["central", "izq", "der"] as const;
export type BeelupCameraId = (typeof BEELUP_CAMERAS)[number];

const DEFAULT_LABELS: Record<BeelupCameraId, string> = {
  central: "Central",
  izq: "Izquierda",
  der: "Derecha",
};

const ALL_CAMERAS = new Set([
  "all",
  "todas",
  "todos",
  "ambas",
  "cada una",
  "todas las camaras",
  "un video por camara",
  "una por camara",
]);

export function isAllBeelupCameras(requested: readonly string[]): boolean {
  return requested.some((item) => ALL_CAMERAS.has(normalizeToken(item)));
}

/** Beelup serves every match from its video servers; a playlist pointing anywhere else is refused. */
const SEGMENT_HOST = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.revivitupartido\.com\//i;
const REQUEST_TIMEOUT_MS = 20_000;

/** One court camera that recorded video for a Beelup match. */
export interface BeelupCamera {
  /** 1-based position in Beelup's camera selector («Cam 1», «Cam 2»). */
  number: number;
  id: BeelupCameraId;
  label: string;
  playlist: string;
  seconds: number;
}

/** Every camera with video for a recorded Beelup match, and how Beelup names it (court and time). */
export interface BeelupCameras {
  title: string;
  cameras: BeelupCamera[];
}

/** A recorded match: its HLS playlist, how long it is and how Beelup names it (court and time). */
export interface BeelupMatch {
  playlist: string;
  seconds: number;
  title: string;
  camera?: BeelupCamera;
  cameraCount?: number;
}

export type BeelupFailure = "not_found" | "untrusted" | "upstream";

export class BeelupError extends Error {
  constructor(
    message: string,
    readonly reason: BeelupFailure = "upstream",
  ) {
    super(message);
  }
}

export function isBeelupCameraId(value: string | null | undefined): value is BeelupCameraId {
  return value === "central" || value === "izq" || value === "der";
}

/** The match id of a Beelup player link («https://beelup.com/player.php?id=38073765»). */
export function beelupId(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    const id = parsed.searchParams.get("id");
    return parsed.hostname.toLowerCase().replace(/^www\./, "") === "beelup.com" && parsed.pathname === "/player.php" && id && /^\d{1,12}$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/** The chosen court camera attached to a queued Beelup link, when one was selected. */
export function beelupCamera(url: string): BeelupCameraId | undefined {
  if (!beelupId(url)) return undefined;
  const camera = new URL(url).searchParams.get("camara");
  return isBeelupCameraId(camera) ? camera : undefined;
}

/** A normalized Beelup link pinned to one court camera. */
export function beelupCameraUrl(url: string, camera: BeelupCameraId): string {
  const id = beelupId(url);
  return id ? `https://beelup.com/player.php?id=${id}&camara=${camera}` : url;
}

/** Seconds of video in an HLS playlist, and whether every segment comes from Beelup's servers. */
export function readPlaylist(text: string): { seconds: number; segments: number; trusted: boolean } {
  const lines = text.split("\n").map((line) => line.trim());
  const seconds = lines.reduce((total, line) => total + (line.startsWith("#EXTINF:") ? Number.parseFloat(line.slice(8)) || 0 : 0), 0);
  const urls = lines.filter((line) => line && !line.startsWith("#"));
  return { seconds, segments: urls.length, trusted: urls.every((url) => SEGMENT_HOST.test(url)) };
}

function normalizeToken(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function readCameraButtons(html: string): Map<BeelupCameraId, number> {
  const buttons = new Map<BeelupCameraId, number>();
  const reserved = new Set<number>();
  for (const match of html.matchAll(/<button\b([^>]*)>([\s\S]{0,120}?)<\/button>/gi)) {
    const id = match[1]?.match(/cargar_video\(\s*['"](central|izq|der)['"]\s*\)/i)?.[1]?.toLowerCase();
    if (!isBeelupCameraId(id) || buttons.has(id)) continue;
    const label = normalizeToken(decodeEntities((match[2] ?? "").replace(/<[^>]*>/g, "")));
    const number = Number(label.match(/^cam(?:ara|era)?\s*([1-9])$/)?.[1] ?? 0);
    buttons.set(id, reserved.has(number) ? 0 : number);
    if (number) reserved.add(number);
  }
  let next = 1;
  for (const [id, number] of buttons) {
    if (number) continue;
    while (reserved.has(next)) next++;
    buttons.set(id, next++);
  }
  return buttons;
}

/**
 * Matches what the owner asked for («1», «Cam 2», «izq», «derecha», «all») against the cameras
 * that actually have video in this match. Returns undefined when any requested camera is absent.
 */
export function resolveBeelupCameras(
  available: readonly BeelupCamera[],
  requested: readonly string[],
  options?: { allowAll?: boolean },
): BeelupCamera[] | undefined {
  if (available.length === 0 || requested.length === 0) return undefined;
  if (isAllBeelupCameras(requested)) {
    return options?.allowAll === false ? undefined : [...available];
  }
  const tokens = requested.map(normalizeToken);
  const picked: BeelupCamera[] = [];
  const seen = new Set<BeelupCameraId>();
  for (const token of tokens) {
    const numberMatch = Number(token.match(/^(?:la\s+)?(?:cam(?:ara)?\s*)?([1-9])$/)?.[1] ?? 0);
    const idMatch: BeelupCameraId | undefined =
      token === "central" || token === "centro"
        ? "central"
        : token === "izq" || token === "izquierda"
          ? "izq"
          : token === "der" || token === "derecha"
            ? "der"
            : undefined;
    const found =
      available.find((camera) => normalizeToken(camera.label) === token) ??
      (numberMatch ? available.find((camera) => camera.number === numberMatch) : undefined) ??
      (idMatch ? available.find((camera) => camera.id === idMatch) : undefined);
    if (!found) return undefined;
    if (!seen.has(found.id)) {
      seen.add(found.id);
      picked.push(found);
    }
  }
  return picked.length > 0 ? picked : undefined;
}

/**
 * Reads a match recorded by Beelup's court cameras: the player page for its name and camera
 * selector labels, and each camera's HLS playlist.
 */
export class BeelupSource {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  private async text(url: string, referer: string): Promise<string> {
    const response = await this.fetchFn(url, { headers: { "user-agent": "Mozilla/5.0", referer }, redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new BeelupError(`beelup answered ${response.status}`, response.status === 404 ? "not_found" : "upstream");
    const reader = response.body?.getReader();
    if (!reader) return "";
    const decoder = new TextDecoder();
    let bytes = 0;
    let body = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return body + decoder.decode();
        bytes += value.byteLength;
        if (bytes > 3 * 1024 * 1024) throw new BeelupError("Beelup response too large");
        body += decoder.decode(value, { stream: true });
      }
    } finally {
      await reader.cancel();
    }
  }

  private async player(id: string) {
    const page = `https://beelup.com/player.php?id=${id}`;
    const html = await this.text(page, "https://beelup.com/");
    const title = decodeEntities(html.match(/<title>([^<]{1,200})<\/title>/i)?.[1] ?? "").trim() || `Partido ${id}`;
    return { page, title, buttons: readCameraButtons(html) };
  }

  private async playlist(id: string, camera: BeelupCameraId, page: string) {
    const playlist = await this.text(`https://beelup.com/obtener.video.playlist.php?id=${id}&camara=${camera}&tipo=todo&formato=m3u8&desde=&duracion=`, page).catch((error: unknown) => {
      if (error instanceof BeelupError && error.reason === "not_found") return "";
      throw error;
    });
    const read = readPlaylist(playlist);
    if (!read.trusted) throw new BeelupError("the playlist points outside Beelup", "untrusted");
    return read.segments ? { playlist, seconds: read.seconds } : undefined;
  }

  async cameras(id: string): Promise<BeelupCameras> {
    const { page, title, buttons } = await this.player(id);
    const order = [...buttons.keys(), ...BEELUP_CAMERAS.filter((camera) => !buttons.has(camera))];
    const playlists = await Promise.all(order.map((camera) => this.playlist(id, camera, page)));
    const reserved = new Set(buttons.values());
    let next = 1;
    const cameras = order.flatMap((camera, index) => {
      const video = playlists[index];
      if (!video) return [];
      while (reserved.has(next)) next++;
      const labeled = buttons.get(camera);
      const number = labeled ?? next++;
      return [{ number, id: camera, label: labeled ? `Cam ${number}` : DEFAULT_LABELS[camera], ...video }];
    });
    if (cameras.length === 0) throw new BeelupError("no video in any camera", "not_found");
    return { title, cameras };
  }

  async match(id: string, camera?: BeelupCameraId): Promise<BeelupMatch> {
    if (camera) {
      const { page, title, buttons } = await this.player(id);
      const video = await this.playlist(id, camera, page);
      if (!video) throw new BeelupError("camera not available", "not_found");
      const number = buttons.get(camera);
      const picked = { id: camera, label: number ? `Cam ${number}` : DEFAULT_LABELS[camera], number: number ?? 1, ...video };
      return { ...video, title, camera: picked, cameraCount: buttons.size };
    }
    const found = await this.cameras(id);
    const best = found.cameras.reduce((current, next) => (next.seconds > current.seconds ? next : current));
    return { playlist: best.playlist, seconds: best.seconds, title: found.title, camera: best, cameraCount: found.cameras.length };
  }
}
