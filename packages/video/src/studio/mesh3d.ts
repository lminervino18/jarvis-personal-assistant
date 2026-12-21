import { hash01 } from "./track.js";

export type Vec = [number, number, number];

export const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec, s: number): Vec => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec): number => Math.hypot(a[0], a[1], a[2]);
export function normalize(a: Vec): Vec {
  const l = length(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

export type Texture = "leather" | "knit" | "carbon" | "smooth";

export interface Material {
  base: Vec;
  /** Blinn-Phong exponent: higher is a tighter highlight. */
  gloss: number;
  spec: number;
  /** 0 keeps the highlight white (plastic); 1 tints it with the base color (metal). */
  metal: number;
  texture?: Texture;
  /** How much the texture bends the normal. */
  bump?: number;
}

/** One facet of the model: four corners, its normal, and what the texture does to the color. */
export interface Mesh {
  material: Material;
  positions: Float32Array;
  quads: Uint32Array;
  normals: Float32Array;
  /** Shading normal of each quad, already bent by the texture. */
  quadNormals: Float32Array;
  centers: Float32Array;
  tint: Float32Array;
  cull: boolean;
  nu: number;
  nv: number;
  density: [number, number];
}

type Surface = (u: number, v: number) => Vec;

/** Value noise in 2D from integer lattice hashes, smooth between lattice points. */
function noise2(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const h = (a: number, b: number) => hash01(Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ seed);
  const sx = xf * xf * (3 - 2 * xf);
  const sy = yf * yf * (3 - 2 * yf);
  const top = h(xi, yi) * (1 - sx) + h(xi + 1, yi) * sx;
  const bottom = h(xi, yi + 1) * (1 - sx) + h(xi + 1, yi + 1) * sx;
  return top * (1 - sy) + bottom * sy;
}

/** Bump height and albedo multiplier at a surface coordinate, for the materials the product can have. */
export function sampleTexture(kind: Texture | undefined, u: number, v: number, density: [number, number]): { height: number; tint: number } {
  const a = u * density[0];
  const b = v * density[1];
  switch (kind) {
    case "leather": {
      const pebble = noise2(a, b, 11) * 0.65 + noise2(a * 2.3, b * 2.3, 29) * 0.35;
      const cell = Math.abs(noise2(a * 0.5, b * 0.5, 5) - 0.5);
      return { height: pebble - cell * 0.6, tint: 0.93 + pebble * 0.12 };
    }
    case "knit": {
      const row = Math.sin(b * Math.PI * 2) * 0.5 + 0.5;
      const col = Math.sin((a + (Math.floor(b) % 2) * 0.5) * Math.PI * 2) * 0.5 + 0.5;
      const weave = row * 0.6 + col * 0.4;
      return { height: weave, tint: 0.86 + weave * 0.24 };
    }
    case "carbon": {
      const cellA = Math.floor(a) + Math.floor(b);
      const along = cellA % 2 === 0 ? Math.sin(a * Math.PI * 2) : Math.sin(b * Math.PI * 2);
      return { height: along * 0.5 + 0.5, tint: cellA % 2 === 0 ? 0.82 + along * 0.1 : 1.02 + along * 0.1 };
    }
    default:
      return { height: 0, tint: 1 };
  }
}

/**
 * Builds a quad mesh from a parametric surface. Normals come from the surface's own derivatives,
 * and the texture bends them per facet so light reveals it up close.
 */
export function surface(material: Material, nu: number, nv: number, f: Surface, options: { flip?: boolean; cull?: boolean; textureDensity?: [number, number] } = {}): Mesh {
  const stride = nv + 1;
  const vertexCount = (nu + 1) * stride;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const eps = 1e-3;
  const sign = options.flip ? -1 : 1;
  const heights = new Float32Array(vertexCount);
  const tints = new Float32Array(vertexCount);
  for (let i = 0; i <= nu; i++) {
    for (let j = 0; j <= nv; j++) {
      const u = i / nu;
      const v = j / nv;
      const p = f(u, v);
      const pu = sub(f(Math.min(1, u + eps), v), f(Math.max(0, u - eps), v));
      const pv = sub(f(u, Math.min(1, v + eps)), f(u, Math.max(0, v - eps)));
      const n = scale(normalize(cross(pu, pv)), sign);
      const k = i * stride + j;
      positions.set(p, k * 3);
      normals.set(n, k * 3);
      const tex = sampleTexture(material.texture, u, v, options.textureDensity ?? [60, 60]);
      heights[k] = tex.height;
      tints[k] = tex.tint;
    }
  }
  const quadTotal = nu * nv;
  const quads = new Uint32Array(quadTotal * 4);
  const quadNormals = new Float32Array(quadTotal * 3);
  const centers = new Float32Array(quadTotal * 3);
  const tint = new Float32Array(quadTotal);
  const bump = material.bump ?? 0;
  let q = 0;
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = (i + 1) * stride + j + 1;
      const d = i * stride + j + 1;
      quads.set([a, b, c, d], q * 4);
      const corners = [a, b, c, d];
      let n: Vec = [0, 0, 0];
      let ctr: Vec = [0, 0, 0];
      for (const k of corners) {
        n = add(n, [normals[k * 3]!, normals[k * 3 + 1]!, normals[k * 3 + 2]!]);
        ctr = add(ctr, [positions[k * 3]!, positions[k * 3 + 1]!, positions[k * 3 + 2]!]);
      }
      n = normalize(n);
      ctr = scale(ctr, 0.25);
      if (bump > 0) {
        const du = (heights[b]! + heights[c]! - heights[a]! - heights[d]!) * 0.5;
        const dv = (heights[d]! + heights[c]! - heights[a]! - heights[b]!) * 0.5;
        const tu = normalize(sub([positions[b * 3]!, positions[b * 3 + 1]!, positions[b * 3 + 2]!], [positions[a * 3]!, positions[a * 3 + 1]!, positions[a * 3 + 2]!]));
        const tv = normalize(sub([positions[d * 3]!, positions[d * 3 + 1]!, positions[d * 3 + 2]!], [positions[a * 3]!, positions[a * 3 + 1]!, positions[a * 3 + 2]!]));
        n = normalize(sub(n, add(scale(tu, du * bump), scale(tv, dv * bump))));
      }
      quadNormals.set(n, q * 3);
      centers.set(ctr, q * 3);
      tint[q] = (tints[a]! + tints[b]! + tints[c]! + tints[d]!) / 4;
      q++;
    }
  }
  return { material, positions, quads, normals, quadNormals, centers, tint, cull: options.cull ?? false, nu, nv, density: options.textureDensity ?? [60, 60] };
}

const TAU = Math.PI * 2;

/** A tube swept along a path with an elliptical section; `up` orients the section's thin side. */
export function sweep(material: Material, path: (t: number) => Vec, side: (t: number) => Vec, radiusA: number, radiusB: number, nu: number, nv: number, options: { cull?: boolean; textureDensity?: [number, number]; taper?: (t: number) => number } = {}): Mesh {
  return surface(
    material,
    nu,
    nv,
    (t, s) => {
      const p = path(t);
      const tangent = normalize(sub(path(Math.min(1, t + 1e-3)), path(Math.max(0, t - 1e-3))));
      const sideways = normalize(side(t));
      const normal = normalize(cross(tangent, sideways));
      const angle = s * TAU;
      const fit = options.taper ? options.taper(t) : 1;
      return add(p, add(scale(sideways, Math.cos(angle) * radiusA * fit), scale(normal, Math.sin(angle) * radiusB * fit)));
    },
    { flip: true, cull: options.cull ?? true, ...(options.textureDensity ? { textureDensity: options.textureDensity } : {}) },
  );
}

export interface HeadphoneColors {
  body: Vec;
  accent: Vec;
  metal: Vec;
}

const CUP_RADIUS = 0.7;
const CUP_Y = -0.5;
const CUP_X = 1.06;

/** Axial position of the cup's outer dome at a given radius: a shallow ellipse from the cap to the rim. */
function dome(r: number): number {
  return 0.22 - 0.36 * (1 - Math.cos(Math.asin(Math.min(1, r / CUP_RADIUS))));
}

/** Over-ear headphones built from sweeps and lathes; unit scale, y up, ear cups at x = ±1.06. */
export function headphones(colors: HeadphoneColors, texture: Texture, quality = 1): Mesh[] {
  const q = (n: number) => Math.max(6, Math.round(n * quality));
  const textured = texture !== "smooth";
  const shell: Material = { base: scale(colors.body, 0.95), gloss: 34, spec: textured ? 0.4 : 0.6, metal: 0.1, texture, bump: textured ? 1.1 : 0 };
  const soft: Material = { base: scale(colors.body, 0.7), gloss: 9, spec: 0.14, metal: 0, texture, bump: textured ? 1.8 : 0 };
  const trim: Material = { base: colors.accent, gloss: 70, spec: 0.85, metal: 0.55 };
  const metal: Material = { base: colors.metal, gloss: 90, spec: 1, metal: 0.95 };
  const meshes: Mesh[] = [];
  const bandPath = (t: number): Vec => [1.06 * Math.cos(Math.PI * t), CUP_Y + 0.82 + 1.0 * Math.sin(Math.PI * t), 0];
  meshes.push(sweep(metal, bandPath, () => [0, 0, 1], 0.1, 0.034, q(90), q(18)));
  meshes.push(
    sweep(
      soft,
      (t) => {
        const a = Math.PI * (0.18 + 0.64 * t);
        return [0.96 * Math.cos(a), CUP_Y + 0.82 + 0.93 * Math.sin(a), 0];
      },
      () => [0, 0, 1],
      0.145,
      0.07,
      q(90),
      q(24),
      { textureDensity: [60, 20], taper: (t) => Math.min(1, Math.sin(Math.PI * t) * 3.2) ** 0.5 },
    ),
  );
  for (const side of [-1, 1]) {
    const cx = side * CUP_X;
    const at = (a: number, r: number, v: number): Vec => [cx + side * a, CUP_Y + r * Math.cos(v * TAU), r * Math.sin(v * TAU) * 0.92];
    meshes.push(
      surface(
        shell,
        q(44),
        q(150),
        (u, v) => {
          const r = CUP_RADIUS * Math.sin((u * Math.PI) / 2);
          return at(dome(r), r, v);
        },
        { cull: true, textureDensity: [24, 110] },
      ),
    );
    meshes.push(sweep(trim, (t) => at(dome(0.47) + 0.012, 0.47, t), (t) => [0, Math.cos(t * TAU), Math.sin(t * TAU) * 0.92], 0.024, 0.02, q(120), q(10)));
    meshes.push(sweep(metal, (t) => at(dome(0.27) + 0.008, 0.27, t), (t) => [0, Math.cos(t * TAU), Math.sin(t * TAU) * 0.92], 0.03, 0.022, q(96), q(10)));
    meshes.push(
      surface(
        { ...metal, base: scale(colors.metal, 0.85), gloss: 140 },
        q(10),
        q(96),
        (u, v) => {
          const r = 0.03 + 0.235 * u;
          return at(dome(r) + 0.006, r, v);
        },
        { cull: false },
      ),
    );
    meshes.push(
      sweep(
        soft,
        (t) => at(-0.2, 0.55, t),
        (t) => [0, Math.cos(t * TAU), Math.sin(t * TAU) * 0.92],
        0.15,
        0.13,
        q(110),
        q(28),
        { textureDensity: [110, 26] },
      ),
    );
    meshes.push(
      sweep(
        metal,
        (t) => {
          const a = Math.PI * t;
          return [cx + side * 0.03, CUP_Y + 0.84 * Math.sin(a), 0.84 * Math.cos(a)];
        },
        () => [1, 0, 0],
        0.034,
        0.034,
        q(48),
        q(12),
      ),
    );
  }
  return meshes;
}
