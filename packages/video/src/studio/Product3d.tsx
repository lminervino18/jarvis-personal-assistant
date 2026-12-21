import type { Scene, StudioStyle } from "@jarvis/contracts";
import { useLayoutEffect, useRef } from "react";
import { headphones, normalize, sampleTexture, type Mesh, type Vec } from "./mesh3d.js";
import { evalTrack, hexToRgb, resolveColor } from "./track.js";

type Product = NonNullable<Scene["product3d"]>;

interface LightSet {
  key: { dir: Vec; color: Vec; power: number };
  fill: { dir: Vec; color: Vec; power: number };
  rim: { dir: Vec; color: Vec; power: number };
  ambient: number;
  envBoost: number;
}

const LIGHTS: Record<Product["light"], LightSet> = {
  studio: {
    key: { dir: normalize([-0.55, 0.85, 0.55]), color: [1, 0.97, 0.92], power: 1.05 },
    fill: { dir: normalize([0.75, 0.2, 0.5]), color: [0.75, 0.85, 1], power: 0.38 },
    rim: { dir: normalize([0.25, 0.45, -0.9]), color: [1, 1, 1], power: 0.7 },
    ambient: 0.2,
    envBoost: 1,
  },
  soft: {
    key: { dir: normalize([-0.35, 0.9, 0.5]), color: [1, 0.98, 0.95], power: 0.8 },
    fill: { dir: normalize([0.6, 0.35, 0.6]), color: [0.9, 0.93, 1], power: 0.5 },
    rim: { dir: normalize([0, 0.4, -1]), color: [1, 1, 1], power: 0.35 },
    ambient: 0.34,
    envBoost: 0.8,
  },
  dramatic: {
    key: { dir: normalize([-0.8, 0.6, 0.35]), color: [1, 0.93, 0.85], power: 1.35 },
    fill: { dir: normalize([0.8, 0.1, 0.4]), color: [0.5, 0.6, 1], power: 0.18 },
    rim: { dir: normalize([0.5, 0.5, -0.8]), color: [0.8, 0.9, 1], power: 1.1 },
    ambient: 0.1,
    envBoost: 1.25,
  },
};

const models = new Map<string, Mesh[]>();

function meshesFor(product: Product, style: StudioStyle, quality: number): Mesh[] {
  const color = (token: string): Vec => {
    const [r, g, b] = hexToRgb(resolveColor(token, style.palette));
    return [r / 255, g / 255, b / 255];
  };
  const key = JSON.stringify([product.model, product.body, product.accent, product.metal, quality < 1 ? "smooth" : product.texture, style.palette.accent, quality]);
  let meshes = models.get(key);
  if (!meshes) {
    meshes = headphones({ body: color(product.body), accent: color(product.accent), metal: color(product.metal) }, quality < 1 ? "smooth" : product.texture, quality);
    models.set(key, meshes);
  }
  return meshes;
}

interface View {
  eye: Vec;
  right: Vec;
  up: Vec;
  forward: Vec;
  focal: number;
  cx: number;
  cy: number;
}

function cameraAt(product: Product, tMs: number, width: number, height: number): View {
  const track = (pick: (key: Product["camera"][number]) => number) => product.camera.map((key) => ({ t: key.t, v: pick(key), ...(key.ease ? { ease: key.ease } : {}) }));
  const azimuth = (evalTrack(track((k) => k.azimuth), tMs, 0) * Math.PI) / 180;
  const elevation = (evalTrack(track((k) => k.elevation), tMs, 10) * Math.PI) / 180;
  const distance = evalTrack(track((k) => k.distance), tMs, 6);
  const target: Vec = [evalTrack(track((k) => k.targetX), tMs, 0), evalTrack(track((k) => k.targetY), tMs, 0), 0];
  const fov = (evalTrack(track((k) => k.fov), tMs, 34) * Math.PI) / 180;
  const eye: Vec = [target[0] + distance * Math.cos(elevation) * Math.sin(azimuth), target[1] + distance * Math.sin(elevation), distance * Math.cos(elevation) * Math.cos(azimuth)];
  const forward = normalize([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
  const right = normalize([-forward[2], 0, forward[0]]);
  const up: Vec = [right[1] * forward[2] - right[2] * forward[1], right[2] * forward[0] - right[0] * forward[2], right[0] * forward[1] - right[1] * forward[0]];
  return { eye, right, up, forward, focal: Math.min(width, height) / 2 / Math.tan(fov / 2), cx: width / 2, cy: height / 2 };
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** The studio around the product as seen in a reflection: a soft box overhead, two strips at the sides and a dim floor. */
function environment(rx: number, ry: number, rz: number, rough: number): number {
  const top = smooth(0.25, 0.95, ry) * 0.95;
  const left = Math.exp(-((rx + 0.55) ** 2) * 14) * smooth(-0.1, 0.4, ry) * 0.9;
  const right = Math.exp(-((rx - 0.75) ** 2) * 18) * smooth(-0.1, 0.4, ry) * 0.5;
  const back = Math.exp(-((rz + 0.7) ** 2) * 10) * 0.4;
  const floor = ry < 0 ? 0.07 + 0.1 * -ry : 0.03;
  return (top + left + right + back + floor) * (1 - rough) + 0.28 * rough;
}

const tone = (x: number) => Math.round(255 * Math.min(1, (x < 0 ? 0 : x) ** 0.8));

/** Color of one facet, from its material, the normal at that point and where the eye is. */
function shade(material: Mesh["material"], tint: number, nx: number, ny: number, nz: number, vx: number, vy: number, vz: number, lights: LightSet, accent: Vec): string {
  const [bx, by, bz] = material.base;
  let ndv = nx * vx + ny * vy + nz * vz;
  if (ndv < 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
    ndv = -ndv;
  }
  const hemisphere = lights.ambient * (0.65 + 0.35 * (ny * 0.5 + 0.5));
  let r = bx * tint * hemisphere;
  let g = by * tint * hemisphere;
  let b = bz * tint * hemisphere;
  const m = material.metal;
  const diffuse = 1 - m * 0.9;
  for (const light of [lights.key, lights.fill, lights.rim]) {
    const [lx, ly, lz] = light.dir;
    const lambert = Math.max(0, nx * lx + ny * ly + nz * lz);
    const k = lambert * light.power * diffuse;
    r += bx * tint * k * light.color[0];
    g += by * tint * k * light.color[1];
    b += bz * tint * k * light.color[2];
    let hx = lx + vx;
    let hy = ly + vy;
    let hz = lz + vz;
    const hl = Math.hypot(hx, hy, hz) || 1;
    hx /= hl;
    hy /= hl;
    hz /= hl;
    const s = Math.max(0, nx * hx + ny * hy + nz * hz) ** material.gloss * material.spec * light.power * lambert;
    r += s * (1 - m + bx * m) * light.color[0];
    g += s * (1 - m + by * m) * light.color[1];
    b += s * (1 - m + bz * m) * light.color[2];
  }
  const rx = -vx + 2 * ndv * nx;
  const ry = -vy + 2 * ndv * ny;
  const rz = -vz + 2 * ndv * nz;
  const rough = 1 / (1 + material.gloss / 18);
  const f0 = 0.04 + 0.9 * m + material.spec * 0.04;
  const reflectivity = f0 + (1 - f0) * (1 - ndv) ** 5;
  const env = environment(rx, ry, rz, rough) * reflectivity * lights.envBoost * 1.25;
  r += env * (1 - m + bx * m);
  g += env * (1 - m + by * m);
  b += env * (1 - m + bz * m);
  const rim = 0.08 * (1 - ndv) ** 2;
  r += accent[0] * rim;
  g += accent[1] * rim;
  b += accent[2] * rim;
  return `rgb(${tone(r)},${tone(g)},${tone(b)})`;
}

const ID_SPAN = 2 ** 20;

function rasterize(ctx: CanvasRenderingContext2D, meshes: Mesh[], view: View, rotation: number, lights: LightSet, accent: Vec, mirrorY: number | undefined, width: number, height: number): void {
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const mirror = mirrorY !== undefined;
  const placed = meshes.map((mesh) => {
    const count = mesh.positions.length / 3;
    const sx = new Float32Array(count);
    const sy = new Float32Array(count);
    const depth = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const px = mesh.positions[i * 3]!;
      let py = mesh.positions[i * 3 + 1]!;
      const pz = mesh.positions[i * 3 + 2]!;
      const x = px * cos + pz * sin;
      const z = -px * sin + pz * cos;
      if (mirror) py = 2 * mirrorY - py;
      const dx = x - view.eye[0];
      const dy = py - view.eye[1];
      const dz = z - view.eye[2];
      const cz = dx * view.forward[0] + dy * view.forward[1] + dz * view.forward[2];
      depth[i] = cz;
      sx[i] = view.cx + ((dx * view.right[0] + dy * view.right[1] + dz * view.right[2]) / cz) * view.focal;
      sy[i] = view.cy - ((dx * view.up[0] + dy * view.up[1] + dz * view.up[2]) / cz) * view.focal;
    }
    return { sx, sy, depth };
  });
  const keys: number[] = [];
  meshes.forEach((mesh, mi) => {
    const { sx, sy, depth } = placed[mi]!;
    const total = mesh.quads.length / 4;
    for (let q = 0; q < total; q++) {
      const a = mesh.quads[q * 4]!;
      const b = mesh.quads[q * 4 + 1]!;
      const c = mesh.quads[q * 4 + 2]!;
      const d = mesh.quads[q * 4 + 3]!;
      const za = depth[a]!;
      const zb = depth[b]!;
      const zc = depth[c]!;
      const zd = depth[d]!;
      if (za < 0.3 || zb < 0.3 || zc < 0.3 || zd < 0.3) continue;
      const minX = Math.min(sx[a]!, sx[b]!, sx[c]!, sx[d]!);
      const maxX = Math.max(sx[a]!, sx[b]!, sx[c]!, sx[d]!);
      const minY = Math.min(sy[a]!, sy[b]!, sy[c]!, sy[d]!);
      const maxY = Math.max(sy[a]!, sy[b]!, sy[c]!, sy[d]!);
      if (maxX < -8 || minX > width + 8 || maxY < -8 || minY > height + 8) continue;
      keys.push(Math.round((200 - (za + zb + zc + zd) / 4) * 4096) * 2 ** 26 + mi * ID_SPAN + q);
    }
  });
  const order = Float64Array.from(keys).sort();
  ctx.lineJoin = "round";
  for (const key of order) {
    const id = key % 2 ** 26;
    const mi = Math.floor(id / ID_SPAN);
    const q = id - mi * ID_SPAN;
    drawQuad(ctx, meshes[mi]!, placed[mi]!, q, view, cos, sin, lights, accent, mirrorY);
  }
}

const GROW = 0.55;

function fillQuad(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, color: string): void {
  const mx = (x0 + x1 + x2 + x3) / 4;
  const my = (y0 + y1 + y2 + y3) / 4;
  const grow = (x: number, y: number, move: (px: number, py: number) => void) => {
    const ex = x - mx;
    const ey = y - my;
    const l = Math.hypot(ex, ey) || 1;
    move(x + (ex / l) * GROW, y + (ey / l) * GROW);
  };
  ctx.fillStyle = color;
  ctx.beginPath();
  grow(x0, y0, (x, y) => ctx.moveTo(x, y));
  grow(x1, y1, (x, y) => ctx.lineTo(x, y));
  grow(x2, y2, (x, y) => ctx.lineTo(x, y));
  grow(x3, y3, (x, y) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.fill();
}

function drawQuad(ctx: CanvasRenderingContext2D, mesh: Mesh, screen: { sx: Float32Array; sy: Float32Array }, q: number, view: View, cos: number, sin: number, lights: LightSet, accent: Vec, mirrorY: number | undefined): void {
  const { sx, sy } = screen;
  const a = mesh.quads[q * 4]!;
  const b = mesh.quads[q * 4 + 1]!;
  const c = mesh.quads[q * 4 + 2]!;
  const d = mesh.quads[q * 4 + 3]!;
  const pos = mesh.positions;
  const nor = mesh.normals;
  const my = mirrorY === undefined ? 0 : mirrorY;
  const flip = mirrorY === undefined ? 1 : -1;
  const toWorldY = (y: number) => (mirrorY === undefined ? y : 2 * my - y);
  const ex = view.eye[0];
  const ey = view.eye[1];
  const ez = view.eye[2];
  const cx0 = mesh.centers[q * 3]!;
  const cy0 = mesh.centers[q * 3 + 1]!;
  const cz0 = mesh.centers[q * 3 + 2]!;
  const wcx = cx0 * cos + cz0 * sin;
  const wcy = toWorldY(cy0);
  const wcz = -cx0 * sin + cz0 * cos;
  let vx = ex - wcx;
  let vy = ey - wcy;
  let vz = ez - wcz;
  const vl = Math.hypot(vx, vy, vz) || 1;
  vx /= vl;
  vy /= vl;
  vz /= vl;
  const fnx0 = mesh.quadNormals[q * 3]!;
  const fny0 = mesh.quadNormals[q * 3 + 1]!;
  const fnz0 = mesh.quadNormals[q * 3 + 2]!;
  const fnx = fnx0 * cos + fnz0 * sin;
  const fny = fny0 * flip;
  const fnz = -fnx0 * sin + fnz0 * cos;
  if (mesh.cull && fnx * vx + fny * vy + fnz * vz <= 0) return;
  const size = Math.max(Math.max(sx[a]!, sx[b]!, sx[c]!, sx[d]!) - Math.min(sx[a]!, sx[b]!, sx[c]!, sx[d]!), Math.max(sy[a]!, sy[b]!, sy[c]!, sy[d]!) - Math.min(sy[a]!, sy[b]!, sy[c]!, sy[d]!));
  const bump = mesh.material.bump ?? 0;
  const textured = mesh.material.texture !== undefined && mesh.material.texture !== "smooth" && bump > 0;
  if (size <= (textured ? 5 : 10)) {
    fillQuad(ctx, sx[a]!, sy[a]!, sx[b]!, sy[b]!, sx[c]!, sy[c]!, sx[d]!, sy[d]!, shade(mesh.material, mesh.tint[q]!, fnx, fny, fnz, vx, vy, vz, lights, accent));
    return;
  }
  const k = textured ? Math.min(5, Math.ceil(size / 5.5)) : Math.min(4, Math.ceil(size / 9));
  const i = Math.floor(q / mesh.nv);
  const j = q - i * mesh.nv;
  const u0 = i / mesh.nu;
  const v0 = j / mesh.nv;
  const eu = 1 / mesh.nu / k;
  const ev = 1 / mesh.nv / k;
  const kind = mesh.material.texture;
  const tux = pos[b * 3]! - pos[a * 3]!;
  const tuy = pos[b * 3 + 1]! - pos[a * 3 + 1]!;
  const tuz = pos[b * 3 + 2]! - pos[a * 3 + 2]!;
  const tul = Math.hypot(tux, tuy, tuz) || 1;
  const tvx = pos[d * 3]! - pos[a * 3]!;
  const tvy = pos[d * 3 + 1]! - pos[a * 3 + 1]!;
  const tvz = pos[d * 3 + 2]! - pos[a * 3 + 2]!;
  const tvl = Math.hypot(tvx, tvy, tvz) || 1;
  const bi = (p: Float32Array, s: number, t: number, axis: number) => (1 - s) * (1 - t) * p[a * 3 + axis]! + s * (1 - t) * p[b * 3 + axis]! + s * t * p[c * 3 + axis]! + (1 - s) * t * p[d * 3 + axis]!;
  const bs = (p: Float32Array, s: number, t: number) => (1 - s) * (1 - t) * p[a]! + s * (1 - t) * p[b]! + s * t * p[c]! + (1 - s) * t * p[d]!;
  for (let si = 0; si < k; si++) {
    const s = (si + 0.5) / k;
    for (let ti = 0; ti < k; ti++) {
      const t = (ti + 0.5) / k;
      let nx = bi(nor, s, t, 0);
      let ny = bi(nor, s, t, 1);
      let nz = bi(nor, s, t, 2);
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      let tint = mesh.tint[q]!;
      if (textured) {
        const u = u0 + s / mesh.nu;
        const v = v0 + t / mesh.nv;
        const here = sampleTexture(kind, u, v, mesh.density);
        const du = sampleTexture(kind, u + eu, v, mesh.density).height - sampleTexture(kind, u - eu, v, mesh.density).height;
        const dv = sampleTexture(kind, u, v + ev, mesh.density).height - sampleTexture(kind, u, v - ev, mesh.density).height;
        tint = here.tint;
        nx -= bump * ((tux / tul) * du + (tvx / tvl) * dv);
        ny -= bump * ((tuy / tul) * du + (tvy / tvl) * dv);
        nz -= bump * ((tuz / tul) * du + (tvz / tvl) * dv);
        const bl = Math.hypot(nx, ny, nz) || 1;
        nx /= bl;
        ny /= bl;
        nz /= bl;
      }
      const px = bi(pos, s, t, 0);
      const py = toWorldY(bi(pos, s, t, 1));
      const pz = bi(pos, s, t, 2);
      const wx = px * cos + pz * sin;
      const wz = -px * sin + pz * cos;
      let sx0 = ex - wx;
      let sy0 = ey - py;
      let sz0 = ez - wz;
      const sl = Math.hypot(sx0, sy0, sz0) || 1;
      sx0 /= sl;
      sy0 /= sl;
      sz0 /= sl;
      const color = shade(mesh.material, tint, nx * cos + nz * sin, ny * flip, -nx * sin + nz * cos, sx0, sy0, sz0, lights, accent);
      const s0 = si / k;
      const s1 = (si + 1) / k;
      const t0 = ti / k;
      const t1 = (ti + 1) / k;
      fillQuad(ctx, bs(sx, s0, t0), bs(sy, s0, t0), bs(sx, s1, t0), bs(sy, s1, t0), bs(sx, s1, t1), bs(sy, s1, t1), bs(sx, s0, t1), bs(sy, s0, t1), color);
    }
  }
}

function project(view: View, p: Vec): [number, number, number] {
  const dx = p[0] - view.eye[0];
  const dy = p[1] - view.eye[1];
  const dz = p[2] - view.eye[2];
  const z = dx * view.forward[0] + dy * view.forward[1] + dz * view.forward[2];
  const x = dx * view.right[0] + dy * view.right[1] + dz * view.right[2];
  const y = dx * view.up[0] + dy * view.up[1] + dz * view.up[2];
  return [view.cx + (x / z) * view.focal, view.cy - (y / z) * view.focal, z];
}

const FLOOR_Y = -1.22;

function drawFloor(ctx: CanvasRenderingContext2D, meshes: Mesh[], view: View, rotation: number, lights: LightSet, width: number, height: number): void {
  const pool = Array.from({ length: 64 }, (_, i) => {
    const a = (i / 64) * Math.PI * 2;
    return project(view, [Math.cos(a) * 3.6, FLOOR_Y, Math.sin(a) * 3.6]);
  });
  if (pool.every((p) => p[2] > 0.2)) {
    const center = project(view, [0, FLOOR_Y, 0]);
    const reach = Math.max(...pool.map((p) => Math.hypot(p[0] - center[0], p[1] - center[1])));
    ctx.save();
    ctx.translate(center[0], center[1]);
    const squash = Math.max(0.12, Math.abs(view.up[1]) * 0.9 + 0.05);
    ctx.scale(1, squash);
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, reach);
    gradient.addColorStop(0, "rgba(255,255,255,0.16)");
    gradient.addColorStop(0.55, "rgba(255,255,255,0.05)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(0, 0, reach, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  const half = document.createElement("canvas");
  half.width = Math.ceil(width / 2);
  half.height = Math.ceil(height / 2);
  const sctx = half.getContext("2d")!;
  sctx.scale(0.5, 0.5);
  sctx.fillStyle = "#000";
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const l = lights.key.dir;
  for (const mesh of meshes) {
    const count = mesh.positions.length / 3;
    const pts = new Float32Array(count * 2);
    let ok = true;
    for (let i = 0; i < count; i++) {
      const px = mesh.positions[i * 3]!;
      const py = mesh.positions[i * 3 + 1]!;
      const pz = mesh.positions[i * 3 + 2]!;
      const wx = px * cos + pz * sin;
      const wz = -px * sin + pz * cos;
      const k = (py - FLOOR_Y) / l[1];
      const [sx, sy, z] = project(view, [wx - l[0] * k, FLOOR_Y, wz - l[2] * k]);
      if (z < 0.2) ok = false;
      pts[i * 2] = sx;
      pts[i * 2 + 1] = sy;
    }
    if (!ok) continue;
    for (let q = 0; q < mesh.quads.length / 4; q++) {
      const a = mesh.quads[q * 4]!;
      const b = mesh.quads[q * 4 + 1]!;
      const c = mesh.quads[q * 4 + 2]!;
      const d = mesh.quads[q * 4 + 3]!;
      sctx.beginPath();
      sctx.moveTo(pts[a * 2]!, pts[a * 2 + 1]!);
      sctx.lineTo(pts[b * 2]!, pts[b * 2 + 1]!);
      sctx.lineTo(pts[c * 2]!, pts[c * 2 + 1]!);
      sctx.lineTo(pts[d * 2]!, pts[d * 2 + 1]!);
      sctx.closePath();
      sctx.fill();
    }
  }
  ctx.save();
  ctx.globalAlpha = 0.55;
  ctx.filter = `blur(${Math.round(Math.min(width, height) * 0.012)}px)`;
  ctx.drawImage(half, 0, 0, width, height);
  ctx.restore();
}

/** Renders the product with a small software rasterizer: the same frame always gives the same pixels. */
export function Product3d({ product, style, tMs, width, height }: { product: Product; style: StudioStyle; tMs: number; width: number; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, width, height);
    const meshes = meshesFor(product, style, 1);
    const lowpoly = meshesFor(product, style, 0.4);
    const view = cameraAt(product, tMs, width, height);
    const rotation = (evalTrack(product.turntable, tMs, 0) * Math.PI) / 180;
    const lights = LIGHTS[product.light];
    const accent = hexToRgb(resolveColor(product.accent, style.palette)).map((c) => c / 255) as Vec;
    if (product.floor) {
      drawFloor(ctx, lowpoly, view, rotation, lights, width, height);
      const contact = project(view, [0, FLOOR_Y, 0]);
      if (contact[1] < height * 0.98 && contact[2] > 0.2) {
        const reflection = document.createElement("canvas");
        reflection.width = width;
        reflection.height = height;
        const rctx = reflection.getContext("2d")!;
        rasterize(rctx, lowpoly, view, rotation, lights, accent, FLOOR_Y, width, height);
        rctx.globalCompositeOperation = "destination-in";
        const fade = rctx.createLinearGradient(0, contact[1], 0, Math.min(height, contact[1] + height * 0.3));
        fade.addColorStop(0, "rgba(0,0,0,0.5)");
        fade.addColorStop(1, "rgba(0,0,0,0)");
        rctx.fillStyle = fade;
        rctx.fillRect(0, contact[1], width, height);
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, contact[1], width, height);
        ctx.clip();
        ctx.drawImage(reflection, 0, 0);
        ctx.restore();
      }
    }
    rasterize(ctx, meshes, view, rotation, lights, accent, undefined, width, height);
    
  });
  return <canvas ref={ref} width={width} height={height} style={{ position: "absolute", left: 0, top: 0, width, height }} />;
}
