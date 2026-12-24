export const DEVICE_KINDS = ["iphone", "android", "tablet", "macbook", "monitor", "navegador"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

export const DEVICE_TONES = ["negro", "grafito", "plata", "blanco"] as const;
export type DeviceTone = (typeof DEVICE_TONES)[number] | `#${string}`;

interface Tone {
  body: string;
  edge: string;
  detail: string;
  ink: string;
}

const TONES: Record<(typeof DEVICE_TONES)[number], Tone> = {
  negro: { body: "#1C1C1E", edge: "#3A3A3C", detail: "#0F0F10", ink: "#F2F2F4" },
  grafito: { body: "#4A4A4F", edge: "#6A6A70", detail: "#323236", ink: "#F2F2F4" },
  plata: { body: "#D8D8DC", edge: "#EDEDF0", detail: "#B4B4BA", ink: "#1C1C1E" },
  blanco: { body: "#F2F2F4", edge: "#FFFFFF", detail: "#D2D2D8", ink: "#1C1C1E" },
};

const mix = (hex: string, target: number, share: number): string => {
  const channel = (offset: number) => Math.round(parseInt(hex.slice(offset, offset + 2), 16) * (1 - share) + target * share);
  return `#${[1, 3, 5].map((offset) => channel(offset).toString(16).padStart(2, "0")).join("")}`;
};

function toneOf(tone: DeviceTone): Tone {
  if (!tone.startsWith("#")) return TONES[tone as (typeof DEVICE_TONES)[number]];
  const luminance = (0.299 * parseInt(tone.slice(1, 3), 16) + 0.587 * parseInt(tone.slice(3, 5), 16) + 0.114 * parseInt(tone.slice(5, 7), 16)) / 255;
  return { body: tone, edge: mix(tone, 255, 0.22), detail: mix(tone, 0, 0.3), ink: luminance > 0.55 ? "#1C1C1E" : "#F2F2F4" };
}

export interface Frame {
  width: number;
  height: number;
  screen: { x: number; y: number; width: number; height: number; radius: number };
  draw: (tone: Tone) => string;
  chrome: (tone: Tone, label: string) => string;
}

const rect = (x: number, y: number, w: number, h: number, r: number, fill: string, extra = "") => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"${extra}/>`;

function phone(screenW: number, screenH: number, bezel: number, radius: number, camera: (cx: number, tone: Tone) => string): Frame {
  const width = screenW + bezel * 2;
  const height = screenH + bezel * 2;
  return {
    width,
    height,
    screen: { x: bezel, y: bezel, width: screenW, height: screenH, radius: radius - bezel },
    draw: (tone) =>
      `${rect(0, 0, width, height, radius, tone.body)}<rect x="1.5" y="1.5" width="${width - 3}" height="${height - 3}" rx="${radius - 1.5}" fill="none" stroke="${tone.edge}" stroke-width="3"/>${rect(-3, height * 0.2, 3, 36, 1.5, tone.detail)}${rect(-3, height * 0.29, 3, 64, 1.5, tone.detail)}${rect(width, height * 0.25, 3, 90, 1.5, tone.detail)}`,
    chrome: (tone) => camera(width / 2, tone),
  };
}

const iphone = phone(390, 844, 14, 62, (cx) => rect(cx - 62, 25, 124, 36, 18, "#0B0B0B"));

const statusBar = (width: number, ink: string, top: number): string =>
  `<text x="56" y="${top + 34}" font-family="Inter" font-size="16" font-weight="700" fill="${ink}">9:41</text>${rect(width - 78, top + 21, 26, 13, 4, "none", ` stroke="${ink}" stroke-opacity="0.6"`)}${rect(width - 75, top + 24, 17, 7, 2, ink)}${rect(width - 51, top + 25, 2, 5, 1, ink, ' fill-opacity="0.6"')}`;

const android = phone(412, 915, 10, 44, (cx, tone) => `<circle cx="${cx}" cy="30" r="9" fill="${tone.detail}"/><circle cx="${cx}" cy="30" r="5" fill="#0B0B0B"/>`);

const tablet = phone(820, 1180, 22, 40, (cx) => `<circle cx="${cx}" cy="11" r="3.5" fill="#0B0B0B"/>`);

function macbook(): Frame {
  const sw = 1440;
  const sh = 900;
  const bezel = 18;
  const lidW = sw + bezel * 2;
  const lidH = sh + bezel * 2;
  const baseW = lidW * 1.16;
  const offset = (baseW - lidW) / 2;
  return {
    width: baseW,
    height: lidH + 26,
    screen: { x: offset + bezel, y: bezel, width: sw, height: sh, radius: 6 },
    draw: (tone) =>
      `${rect(offset, 0, lidW, lidH, 22, tone.body)}<rect x="${offset + 1.5}" y="1.5" width="${lidW - 3}" height="${lidH - 3}" rx="21" fill="none" stroke="${tone.edge}" stroke-width="3"/><path d="M0 ${lidH}h${baseW}v6a20 20 0 0 1-20 20H20A20 20 0 0 1 0 ${lidH + 6}z" fill="${tone.edge}"/><path d="M${baseW / 2 - 90} ${lidH}h180v8a10 10 0 0 1-10 10h-160a10 10 0 0 1-10-10z" fill="${tone.detail}"/>`,
    chrome: (tone) => `<circle cx="${offset + lidW / 2}" cy="${bezel / 2}" r="3" fill="${tone.detail}"/>`,
  };
}

function monitor(): Frame {
  const sw = 1600;
  const sh = 900;
  const bezel = 20;
  const chin = 36;
  const width = sw + bezel * 2;
  const height = sh + bezel + chin;
  const neckW = 150;
  const baseW = 420;
  return {
    width,
    height: height + 170,
    screen: { x: bezel, y: bezel, width: sw, height: sh, radius: 4 },
    draw: (tone) =>
      `${rect(0, 0, width, height, 22, tone.body)}<rect x="1.5" y="1.5" width="${width - 3}" height="${height - 3}" rx="21" fill="none" stroke="${tone.edge}" stroke-width="3"/><path d="M${width / 2 - neckW / 2} ${height}h${neckW}l24 130h-${neckW + 48}z" fill="${tone.detail}"/>${rect(width / 2 - baseW / 2, height + 126, baseW, 22, 11, tone.edge)}`,
    chrome: (tone) => `<circle cx="${width / 2}" cy="${bezel / 2}" r="3" fill="${tone.detail}"/>`,
  };
}

function navegador(): Frame {
  const sw = 1280;
  const sh = 760;
  const head = 56;
  return {
    width: sw,
    height: sh + head,
    screen: { x: 0, y: head, width: sw, height: sh, radius: 0 },
    draw: (tone) =>
      `<rect width="${sw}" height="${sh + head}" rx="14" fill="${tone.body}"/><path d="M0 14a14 14 0 0 1 14-14h${sw - 28}a14 14 0 0 1 14 14v${head - 14}H0z" fill="${tone.edge}"/>`,
    chrome: (tone, label) =>
      `<circle cx="28" cy="28" r="7" fill="#C45A4A"/><circle cx="50" cy="28" r="7" fill="#C98A2B"/><circle cx="72" cy="28" r="7" fill="#7E8F5E"/>${rect(120, 14, sw - 240, 28, 14, tone.ink === "#1C1C1E" ? "#FFFFFF" : tone.detail)}<text x="146" y="33" font-family="Inter" font-size="14" fill="${tone.ink}" fill-opacity="0.7">${label}</text>`,
  };
}

const FRAMES: Record<DeviceKind, () => Frame> = {
  iphone: () => iphone,
  android: () => android,
  tablet: () => tablet,
  macbook,
  monitor,
  navegador,
};

export const frameOf = (kind: DeviceKind): Frame => FRAMES[kind]();

export interface DeviceOptions {
  kind: DeviceKind;
  x: number;
  y: number;
  width: number;
  tone: DeviceTone;
  rotate: number;
  shadow: boolean;
  bar: boolean;
  screen: string;
  label: string;
  id: string;
}

const num = (value: number): string => String(Math.round(value * 100) / 100);

/** One device, as an SVG group placed at x, y with the given width; the screen content is drawn in the screen's own coordinates. */
export function deviceGroup(options: DeviceOptions): string {
  const frame = frameOf(options.kind);
  const tone = toneOf(options.tone);
  const scale = options.width / frame.width;
  const { screen } = frame;
  const clip = `dsg-clip-${options.id}`;
  const blur = `dsg-shadow-${options.id}`;
  const pivot = `${num(options.width / 2)} ${num((frame.height * scale) / 2)}`;
  const bar = options.bar && (options.kind === "iphone" || options.kind === "android") ? statusBar(screen.width, "#1C1C1E", 0) : "";
  const home = options.bar && options.kind === "iphone" ? rect(screen.width / 2 - 70, screen.height - 14, 140, 5, 2.5, "#1C1C1E", ' fill-opacity="0.75"') : "";
  const filter = options.shadow ? `<filter id="${blur}" x="-30%" y="-20%" width="160%" height="150%"><feGaussianBlur stdDeviation="${num(26 * scale + 8)}"/></filter><g filter="url(#${blur})" opacity="0.28" transform="translate(0 ${num(34 * scale)}) scale(${num(scale)})">${rect(0, 0, frame.width, frame.height, 40, "#1C1C1E")}</g>` : "";
  return `<g transform="translate(${num(options.x)} ${num(options.y)}) rotate(${num(options.rotate)} ${pivot})"><defs><clipPath id="${clip}"><rect width="${screen.width}" height="${screen.height}" rx="${screen.radius}"/></clipPath></defs>${filter}<g transform="scale(${num(scale)})">${frame.draw(tone)}<g transform="translate(${screen.x} ${screen.y})"><rect width="${screen.width}" height="${screen.height}" rx="${screen.radius}" fill="#FFFFFF"/><g clip-path="url(#${clip})">${options.screen}${bar}${home}</g></g>${frame.chrome(tone, options.label)}</g></g>`;
}

export function deviceSpec(kind: DeviceKind): { kind: DeviceKind; width: number; height: number; screen: { width: number; height: number } } {
  const frame = frameOf(kind);
  return { kind, width: Math.round(frame.width), height: Math.round(frame.height), screen: { width: frame.screen.width, height: frame.screen.height } };
}

const ATTRIBUTE = /([a-z][\w-]*)="([^"]*)"/gi;

function attributes(raw: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const match of raw.matchAll(ATTRIBUTE)) found[match[1]!.toLowerCase()] = match[2]!;
  return found;
}

const isKind = (value: string | undefined): value is DeviceKind => DEVICE_KINDS.some((kind) => kind === value);
const isTone = (value: string | undefined): value is DeviceTone => DEVICE_TONES.some((tone) => tone === value) || /^#[0-9a-f]{6}$/i.test(value ?? "");

/**
 * Replaces every `<device tipo="iphone" x y ancho tono giro sombra barra>pantalla</device>` with the drawn device.
 * The screen is written in the device's own units (see deviceSpec); `standalone` wraps each one in its own `<svg>` for HTML.
 */
export function expandDevices(source: string, options: { standalone: boolean }): string {
  let count = 0;
  return source.replace(/<device\b([^>]*?)(?:\/>|>([\s\S]*?)<\/device>)/gi, (_whole, raw: string, inner: string | undefined) => {
    const given = attributes(raw);
    const kind = isKind(given.tipo) ? given.tipo : "iphone";
    count += 1;
    const frame = frameOf(kind);
    const width = Number(given.ancho) > 0 ? Number(given.ancho) : frame.width;
    const group = deviceGroup({
      kind,
      x: options.standalone ? 0 : Number(given.x) || 0,
      y: options.standalone ? 0 : Number(given.y) || 0,
      width,
      tone: isTone(given.tono) ? given.tono : "negro",
      rotate: Number(given.giro) || 0,
      shadow: given.sombra !== "no" && given.sombra !== "false",
      bar: given.barra !== "no" && given.barra !== "false",
      screen: inner ?? `<rect width="${frame.screen.width}" height="${frame.screen.height}" fill="#F2F2F4"/>`,
      label: (given.direccion ?? "ejemplo.com").slice(0, 40).replace(/[<>&"]/g, ""),
      id: `${count}-${kind}`,
    });
    if (!options.standalone) return group;
    const height = (frame.height * width) / frame.width;
    const pad = Math.round(width * 0.12);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-pad} ${-pad} ${num(width + pad * 2)} ${num(height + pad * 2)}" width="${num(width + pad * 2)}" height="${num(height + pad * 2)}" style="max-width:100%;height:auto;overflow:visible">${group}</svg>`;
  });
}
