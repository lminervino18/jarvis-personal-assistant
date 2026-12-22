import type { DeviceKind } from "@jarvis/contracts";
export type DeviceToneName = "carbon" | "espresso" | "crema" | "arena";

export interface Tone {
  body: string;
  edge: string;
  detail: string;
  ink: string;
}

export const TONES: Record<DeviceToneName, Tone> = {
  carbon: { body: "#2B2B2B", edge: "#4A4A4A", detail: "#1A1A1A", ink: "#EFE7DB" },
  espresso: { body: "#5A4030", edge: "#7A5C46", detail: "#3E2B20", ink: "#EFE7DB" },
  crema: { body: "#EFE7DB", edge: "#FFFFFF", detail: "#D9C9B4", ink: "#2B2B2B" },
  arena: { body: "#D9C9B4", edge: "#EFE7DB", detail: "#B8A68E", ink: "#2B2B2B" },
};

export interface Frame {
  width: number;
  height: number;
  screen: { x: number; y: number; width: number; height: number; radius: number };
  draw: (tone: Tone) => string;
  chrome: (tone: Tone) => string;
}

export const rect = (x: number, y: number, w: number, h: number, r: number, fill: string, extra = "") => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"${extra}/>`;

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

export const statusBar = (width: number, ink: string, top: number): string =>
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
    chrome: (tone) =>
      `<circle cx="28" cy="28" r="7" fill="#C45A4A"/><circle cx="50" cy="28" r="7" fill="#C98A2B"/><circle cx="72" cy="28" r="7" fill="#7E8F5E"/>${rect(120, 14, sw - 240, 28, 14, tone.body === "#EFE7DB" || tone.body === "#D9C9B4" ? "#FFFFFF" : tone.detail)}<text x="146" y="33" font-family="Inter" font-size="14" fill="${tone.ink}" fill-opacity="0.7">tunegocio.com.ar</text>`,
  };
}

const FRAMES: Record<DeviceKind, () => Frame> = {
  iphone: () => iphone,
  android: () => android,
  tablet: () => tablet,
  macbook,
  monitor,
  browser: navegador,
};

export const frameOf = (kind: DeviceKind): Frame => FRAMES[kind]();


