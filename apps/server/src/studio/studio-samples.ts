import { StudioPlan, StudioRequest } from "@jarvis/contracts";

export type SampleName = "logo" | "eclipse" | "product" | "edit" | "pizzeria" | "padel";

const keys = (...pairs: [number, number, string?][]) => pairs.map(([t, v, ease]) => ({ t, v, ...(ease ? { ease } : {}) }));

const LOGO_STYLE = {
  palette: { bg: "#0f0e13", ink: "#f4efe6", accent: "#ff5a2c", accent2: "#2de1c2", paper: "#f4efe6" },
  fonts: { display: "Montserrat", body: "Inter" },
  provisional: true,
} as const;

/** The wordmark exactly as it rests at the end of the rhythm scene, so the closing scene starts on the same picture. */
const wordmark = (extra: Record<string, unknown> = {}) => ({ id: "marca", type: "text", text: "Lorenzo{+}Juan", size: 11, weight: 800, color: "ink", highlight: "accent2", font: "display", tracking: -0.01, maxWidth: 1, x: 0.5, y: 0.5, ...extra });

function logoScenes() {
  const marquee = (id: string, text: string, y: number, from: number, to: number, outlined: boolean, color: string) => ({
    id,
    type: "text",
    text,
    size: 13,
    weight: 900,
    wrap: false,
    color: outlined ? "bg" : color,
    ...(outlined ? { outline: color } : {}),
    x: keys([0, from, "linear"], [4000, to, "out"]),
    y,
    opacity: keys([0, 1], [3200, 1, "inout"], [3900, 0.12]),
  });
  return [
    {
      id: "apertura",
      name: "Entran los nombres",
      durationMs: 4600,
      background: { kind: "radial", colors: ["#1b1a24", "bg"] },
      layers: [
        { id: "lorenzo", type: "text", text: "Lorenzo", size: 15, weight: 800, color: "ink", maxWidth: 1, x: keys([0, -0.45], [200, -0.45, "expo"], [950, 0.5]), y: 0.355, opacity: keys([0, 1], [3300, 1, "in"], [4000, 0.0]), scale: keys([0, 1], [3000, 1, "inout"], [4000, 1.4]) },
        { id: "juan", type: "text", text: "Juan", size: 15, weight: 800, color: "accent", maxWidth: 1, x: keys([0, 1.45], [200, 1.45, "expo"], [950, 0.5]), y: 0.645, opacity: keys([0, 1], [3300, 1, "in"], [4000, 0.0]), scale: keys([0, 1], [3000, 1, "inout"], [4000, 1.4]) },
        { id: "union-a", type: "shape", shape: "line", w: keys([0, 13.6]), h: 0.9, x: 0.5, y: 0.43, rotate: 90, fill: "accent2", glow: 18, progress: keys([1500, 0, "out"], [2000, 1]), opacity: keys([0, 1], [3000, 1, "in"], [3500, 0]) },
        { id: "union-b", type: "shape", shape: "line", w: keys([0, 13.6]), h: 0.9, x: 0.5, y: 0.57, rotate: 90, fill: "accent2", glow: 18, progress: keys([1500, 0, "out"], [2000, 1]), opacity: keys([0, 1], [3000, 1, "in"], [3500, 0]) },
        { id: "mas", type: "shape", shape: "plus", w: 11, fill: "accent2", glow: 26, x: 0.5, y: 0.5, rotate: keys([1150, -120, "back"], [1800, 0, "inout"], [2700, 0, "in"], [4300, 180]), scale: keys([0, 0], [1150, 0, "back"], [1800, 1, "inout"], [2700, 1, "in"], [4100, 36]) },
      ],
      cues: [
        { atMs: 80, kind: "whoosh", gain: 0.8, pan: -0.7 },
        { atMs: 120, kind: "whoosh", gain: 0.8, pan: 0.7 },
        { atMs: 950, kind: "hit", gain: 0.95 },
        { atMs: 1250, kind: "pop", gain: 0.8 },
        { atMs: 1700, kind: "shimmer", gain: 0.5 },
        { atMs: 2700, kind: "riser", gain: 0.7 },
        { atMs: 4150, kind: "boom", gain: 0.9 },
      ],
      transitionOut: { kind: "iris", ms: 500, color: "accent2", x: 0.5, y: 0.5 },
    },
    {
      id: "ritmo",
      name: "Tipografía en movimiento",
      durationMs: 5400,
      background: { kind: "radial", colors: ["#1b1a24", "bg"] },
      layers: [
        marquee("fila-1", "LORENZO + JUAN + LORENZO + JUAN + LORENZO + JUAN", 0.17, -0.1, -1.3, false, "ink"),
        marquee("fila-2", "LORENZO + JUAN + LORENZO + JUAN + LORENZO + JUAN", 0.32, -1.5, -0.2, true, "accent"),
        marquee("fila-3", "LORENZO + JUAN + LORENZO + JUAN + LORENZO + JUAN", 0.68, -0.1, -1.3, true, "ink"),
        marquee("fila-4", "LORENZO + JUAN + LORENZO + JUAN + LORENZO + JUAN", 0.83, -1.5, -0.2, false, "accent"),
        { id: "mas-central", type: "shape", shape: "plus", w: 20, fill: "accent2", glow: 30, x: 0.5, y: 0.5, rotate: keys([0, 90, "out"], [3500, 270, "inout"], [3900, 360]), scale: keys([0, 0, "back"], [350, 1, "inout"], [1200, 1.12, "inout"], [1700, 1, "inout"], [2200, 1.12, "inout"], [2700, 1, "inout"], [3200, 1.1, "inout"], [3850, 0.0]) },
        wordmark({ reveal: "chars-rise", fromMs: 3750, revealMs: 420, staggerMs: 38 }),
      ],
      cues: [
        { atMs: 100, kind: "swell", gain: 0.55 },
        { atMs: 350, kind: "hit", gain: 0.9 },
        { atMs: 1200, kind: "tick", gain: 0.6 },
        { atMs: 1700, kind: "tick", gain: 0.6 },
        { atMs: 2200, kind: "tick", gain: 0.6 },
        { atMs: 2700, kind: "tick", gain: 0.6 },
        { atMs: 2900, kind: "riser", gain: 0.7 },
        { atMs: 3800, kind: "boom", gain: 0.8 },
        { atMs: 3850, kind: "chime", gain: 0.6 },
      ],
      transitionIn: { kind: "iris", ms: 600, color: "accent2", x: 0.5, y: 0.5 },
    },
    {
      id: "cierre",
      name: "Cierre",
      durationMs: 2000,
      background: { kind: "radial", colors: ["#1b1a24", "bg"] },
      layers: [
        wordmark(),
        { id: "subrayado", type: "shape", shape: "line", w: 36, h: 0.8, fill: "accent", x: 0.5, y: 0.575, glow: 12, progress: keys([0, 0, "out"], [900, 1]) },
      ],
      camera: { zoom: keys([0, 1, "out"], [2000, 1.045]) },
      cues: [{ atMs: 150, kind: "shimmer", gain: 0.55 }],
    },
  ];
}

export function logoPlan(): StudioPlan {
  return StudioPlan.parse({
    title: "Lorenzo+Juan",
    format: "vertical",
    logline: "Presentación del nombre Lorenzo+Juan: los nombres se encuentran en el signo +.",
    style: LOGO_STYLE,
    scenes: logoScenes(),
    audio: { voice: "none", music: { kind: "pulse", bpm: 120, level: 0.5 }, sfx: true },
    captions: { enabled: false },
    notes: ["Estilo provisional: todavía no hay logo, colores ni tipografías aprobados para Lorenzo+Juan."],
  });
}

/** The same video with only the last two seconds changed to say «Próximamente»; the first scenes are kept as they were. */
export function logoComingSoonPlan(): StudioPlan {
  const base = logoPlan();
  const closing = {
    id: "cierre",
    name: "Próximamente",
    durationMs: 2000,
    background: { kind: "radial", colors: ["#1b1a24", "bg"] },
    layers: [
      wordmark({ scale: keys([0, 1], [450, 0.564, "inout"]), y: keys([0, 0.5], [450, 0.38, "inout"]) }),
      { id: "proximamente", type: "text", text: "Próximamente", size: 10, weight: 800, color: "accent", maxWidth: 1, x: 0.5, y: 0.54, reveal: "chars-rise", fromMs: 450, revealMs: 420, staggerMs: 40 },
      { id: "subrayado", type: "shape", shape: "line", w: 36, h: 0.8, fill: "accent2", x: 0.5, y: 0.64, glow: 12, progress: keys([450, 0, "out"], [1300, 1]) },
    ],
    camera: { zoom: keys([0, 1, "out"], [2000, 1.045]) },
    cues: [{ atMs: 450, kind: "whoosh", gain: 0.6 }, { atMs: 700, kind: "chime", gain: 0.7 }],
  };
  return StudioPlan.parse({ ...base, scenes: [...base.scenes.slice(0, 2), closing], notes: [...base.notes, "Versión 2: solo cambian los últimos 2 segundos."] });
}

const SPACE = {
  palette: { bg: "#03050d", ink: "#f2f6ff", accent: "#ffb830", accent2: "#5ec8ff", paper: "#f2f6ff" },
  fonts: { display: "Space Grotesk", body: "Inter" },
  provisional: true,
} as const;

const SPACE_BG = { kind: "radial", colors: ["#0d1733", "bg"], stars: 170 } as const;

const sun = (extra: Record<string, unknown> = {}) => ({ id: "sol", type: "shape", shape: "circle", w: 30, fill: "#fff6c8", fill2: "#ff9a1f", gradient: "radial", glow: 70, x: 0.13, y: 0.5, ...extra });
const earth = (extra: Record<string, unknown> = {}) => ({ id: "tierra", type: "shape", shape: "circle", w: 11, fill: "#7fd4ff", fill2: "#0b4a9e", gradient: "radial", glow: 22, x: 0.82, y: 0.5, ...extra });
const moon = (extra: Record<string, unknown> = {}) => ({ id: "luna", type: "shape", shape: "circle", w: 4.2, fill: "#f1f1f1", fill2: "#7c7c86", gradient: "radial", x: 0.7, y: 0.5, ...extra });
const label = (id: string, text: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({ id, type: "text", text, size: 4.6, weight: 700, color: "ink", x, y, reveal: "fade", revealMs: 400, maxWidth: 0.3, ...extra });
const tag = { id: "aviso", type: "text", text: "Esquema fuera de escala", size: 3.4, weight: 500, font: "body", color: "accent", x: 0.8, y: 0.07, maxWidth: 0.4, opacity: 0.9 };

export function eclipsePlan(): StudioPlan {
  return StudioPlan.parse({
    title: "Cómo se forma un eclipse solar",
    format: "horizontal",
    logline: "Esquema animado de la alineación Sol, Luna y Tierra y la sombra que produce.",
    style: SPACE,
    scenes: [
      {
        id: "actores",
        name: "Sol, Luna y Tierra",
        durationMs: 4500,
        background: SPACE_BG,
        layers: [
          sun({ scale: keys([0, 0, "back"], [600, 1]) }),
          earth({ scale: keys([700, 0, "back"], [1300, 1]) }),
          moon({ orbit: { cx: 0.82, cy: 0.5, r: 21.3, squash: 1, fromDeg: 180, toDeg: 180, startMs: 0, endMs: 1000 }, scale: keys([1400, 0, "back"], [2000, 1]) }),
          label("l-sol", "Sol", 0.13, 0.72, { fromMs: 500 }),
          label("l-tierra", "Tierra", 0.82, 0.67, { fromMs: 1200 }),
          label("l-luna", "Luna", 0.7, 0.4, { fromMs: 1900 }),
          tag,
        ],
        narration: { text: "Tres protagonistas: el Sol, la Luna y la Tierra.", delayMs: 300 },
        cues: [{ atMs: 200, kind: "pop", gain: 0.7 }, { atMs: 800, kind: "pop", gain: 0.7 }, { atMs: 1500, kind: "pop", gain: 0.7 }, { atMs: 2100, kind: "shimmer", gain: 0.4 }],
      },
      {
        id: "orbita",
        name: "La Luna orbita la Tierra",
        durationMs: 6100,
        background: SPACE_BG,
        layers: [
          sun(),
          earth(),
          { id: "orbita-anillo", type: "shape", shape: "ring", w: 42.6, fill: "none", stroke: "#8fb6ff", strokeWidth: 8, x: 0.82, y: 0.5, opacity: 0.45, progress: keys([0, 0, "out"], [1500, 1]) },
          moon({ orbit: { cx: 0.82, cy: 0.5, r: 21.3, squash: 1, fromDeg: 180, toDeg: 540, startMs: 800, endMs: 5600, ease: "inout" } }),
          label("l-sol", "Sol", 0.13, 0.72),
          label("l-luna", "Luna", 0.7, 0.4, { opacity: keys([0, 1], [800, 1], [1300, 0]) }),
          { id: "flecha", type: "text", text: "Una vuelta a la Tierra", size: 4.4, weight: 600, color: "accent2", x: 0.47, y: 0.2, reveal: "slide-left", fromMs: 1000, revealMs: 500, maxWidth: 0.4 },
          tag,
        ],
        narration: { text: "La Luna da vueltas alrededor de la Tierra, y la Tierra alrededor del Sol.", delayMs: 300 },
        cues: [{ atMs: 700, kind: "whoosh", gain: 0.55 }, { atMs: 1400, kind: "tick", gain: 0.4 }],
      },
      {
        id: "alineacion",
        name: "La alineación",
        durationMs: 6600,
        background: SPACE_BG,
        layers: [
          { id: "luz", type: "shape", shape: "polygon", points: [[-1, -0.55], [1, -0.12], [1, 0.12], [-1, 0.55]], w: 69, h: 16, fill: "#ffe9a8", x: 0.475, y: 0.5, opacity: keys([0, 0], [600, 0.16, "out"], [4300, 0.16], [5000, 0.05, "inout"]) },
          sun(),
          earth(),
          { id: "penumbra", type: "shape", shape: "polygon", points: [[-1, -0.25], [1, -1], [1, 1], [-1, 0.25]], w: 12.5, h: 11, fill: "#000000", x: 0.76, y: 0.5, opacity: keys([0, 0], [3800, 0], [4900, 0.38, "out"]) },
          { id: "umbra", type: "shape", shape: "polygon", points: [[-1, -1], [1, 0], [-1, 1]], w: 12.5, h: 4.2, fill: "#000000", x: 0.76, y: 0.5, opacity: keys([0, 0], [4000, 0], [5000, 0.92, "out"]) },
          moon({ x: keys([0, 0.595, "inout"], [2800, 0.7]), y: 0.5 }),
          label("l-sol", "Sol", 0.13, 0.72),
          label("l-tierra", "Tierra", 0.82, 0.67),
          label("l-luna", "Luna", 0.7, 0.38),
          label("l-sombra", "Sombra de la Luna", 0.76, 0.36, { fromMs: 5000, color: "accent", maxWidth: 0.3 }),
          tag,
        ],
        narration: { text: "Cuando los tres quedan alineados, la Luna tapa la luz del Sol y proyecta su sombra sobre la Tierra.", delayMs: 300 },
        cues: [{ atMs: 600, kind: "swell", gain: 0.4 }, { atMs: 2800, kind: "hit", gain: 0.6 }, { atMs: 4900, kind: "boom", gain: 0.55 }],
      },
      {
        id: "sombra",
        name: "La sombra llega a la Tierra",
        durationMs: 6100,
        background: SPACE_BG,
        layers: [
          sun({ x: -0.04, w: 42, glow: 80 }),
          moon({ x: 0.3, w: 7.5, fill: "#f1f1f1" }),
          { id: "cono-penumbra", type: "shape", shape: "polygon", points: [[-1, -0.3], [1, -1], [1, 1], [-1, 0.3]], w: 22, h: 44, fill: "#000000", x: 0.4, y: 0.5, opacity: 0.32 },
          { id: "cono-umbra", type: "shape", shape: "polygon", points: [[-1, -1], [1, -0.08], [1, 0.08], [-1, 1]], w: 22, h: 7.5, fill: "#000000", x: 0.4, y: 0.5, opacity: 0.9 },
          { id: "tierra-grande", type: "shape", shape: "circle", w: 64, fill: "#7fd4ff", fill2: "#0b4a9e", gradient: "radial", glow: 30, x: 0.86, y: 0.5 },
          { id: "mancha", type: "shape", shape: "circle", w: 5.6, fill: "#000000", x: 0.6, y: 0.5, opacity: 0.9, glow: 10 },
          label("l-total", "Sombra total", 0.43, 0.2, { size: 4.2, maxWidth: 0.25, color: "accent", fromMs: 1600 }),
          { id: "flecha-total", type: "shape", shape: "arrow", w: 8, h: 6, stroke: "accent", fill: "accent", x: 0.5, y: 0.3, rotate: 62, progress: keys([1800, 0, "out"], [2600, 1]), opacity: keys([1800, 0], [1900, 1]) },
          label("l-penumbra", "Penumbra: se ve parcial", 0.5, 0.78, { size: 4.2, maxWidth: 0.3, fromMs: 3400, color: "accent2" }),
          label("l-luna", "Luna", 0.3, 0.38, { size: 4.4 }),
          label("l-tierra", "Tierra", 0.86, 0.88, { size: 4.4 }),
          tag,
        ],
        narration: { text: "Desde la zona de sombra, el Sol se ve tapado del todo o en parte.", delayMs: 300 },
        cues: [{ atMs: 300, kind: "whoosh", gain: 0.5 }, { atMs: 1700, kind: "pop", gain: 0.6 }, { atMs: 3400, kind: "pop", gain: 0.6 }],
      },
      {
        id: "cierre",
        name: "Fuera de escala",
        durationMs: 6700,
        background: SPACE_BG,
        layers: [
          sun({ w: 14, x: 0.3, y: 0.62 }),
          moon({ w: 2.6, x: 0.52, y: 0.62 }),
          earth({ w: 6, x: 0.7, y: 0.62 }),
          { id: "titulo", type: "text", text: "Esquema fuera de escala", size: 8.2, weight: 700, color: "accent", x: 0.5, y: 0.26, maxWidth: 0.9, reveal: "words-rise", revealMs: 600, staggerMs: 140 },
          { id: "subtitulo", type: "text", text: "Los tamaños y las distancias reales son mucho mayores", size: 4.4, weight: 400, font: "body", color: "paper", x: 0.5, y: 0.42, maxWidth: 0.8, reveal: "fade", fromMs: 1200, revealMs: 600 },
        ],
        narration: { text: "Ojo: es un esquema fuera de escala. En la realidad, todo está mucho más lejos.", delayMs: 300 },
        cues: [{ atMs: 300, kind: "hit", gain: 0.5 }, { atMs: 1200, kind: "chime", gain: 0.5 }],
        transitionOut: { kind: "fade", ms: 500, color: "bg" },
      },
    ],
    audio: { voice: "natural", music: { kind: "ambient", bpm: 80, level: 0.4 }, sfx: true },
    captions: { enabled: true, style: "bold", position: "bottom" },
    notes: ["Esquema fuera de escala (se aclara en pantalla y en la narración).", "Los tiempos de los subtítulos dependen de la voz usada."],
  });
}

const PRODUCT = {
  palette: { bg: "#07080d", ink: "#f5f3ee", accent: "#ff7a45", accent2: "#7fd3ff", paper: "#f5f3ee" },
  fonts: { display: "Montserrat", body: "Inter" },
  provisional: true,
} as const;

const PRODUCT_BG = { kind: "radial", colors: ["#2a2d3e", "bg"] } as const;

const headphones = (camera: unknown[]) => ({ model: "headphones", body: "#1b1d26", accent: "accent", metal: "#c9ccd6", light: "studio", floor: true, texture: "leather", camera });

export function productPlan(): StudioPlan {
  return StudioPlan.parse({
    title: "AURA One (producto ficticio)",
    format: "vertical",
    logline: "Auriculares ficticios en 3D: primer plano de textura, vuelta de cámara y cierre de producto.",
    style: PRODUCT,
    scenes: [
      {
        id: "textura",
        name: "Primer plano de textura",
        durationMs: 3000,
        background: PRODUCT_BG,
        product3d: headphones([
          { t: 0, azimuth: 28, elevation: 6, distance: 2.3, targetX: 0.95, targetY: -0.45, fov: 34 },
          { t: 3000, azimuth: 28, elevation: 6, distance: 2.7, targetX: 0.95, targetY: -0.42, fov: 34, ease: "linear" },
        ]),
        layers: [{ id: "tag", type: "text", text: "Producto ficticio", size: 3.6, weight: 500, font: "body", color: "paper", x: 0.5, y: 0.8, opacity: 0.8, reveal: "fade", fromMs: 300, revealMs: 500 }],
        cues: [{ atMs: 0, kind: "swell", gain: 0.5 }],
        transitionIn: { kind: "fade", ms: 350, color: "bg" },
      },
      {
        id: "vuelta",
        name: "Vuelta de cámara",
        durationMs: 4200,
        background: PRODUCT_BG,
        product3d: headphones([
          { t: 0, azimuth: 28, elevation: 6, distance: 2.7, targetX: 0.95, targetY: -0.42, fov: 34, ease: "inout" },
          { t: 4200, azimuth: 388, elevation: 14, distance: 7, targetX: 0, targetY: 0.05, fov: 34 },
        ]),
        layers: [{ id: "tag", type: "text", text: "Producto ficticio", size: 3.6, weight: 500, font: "body", color: "paper", x: 0.5, y: 0.8, opacity: 0.8 }],
        cues: [{ atMs: 0, kind: "whoosh", gain: 0.7 }, { atMs: 2800, kind: "riser", gain: 0.5 }],
      },
      {
        id: "cierre",
        name: "Cierre de producto",
        durationMs: 2800,
        background: PRODUCT_BG,
        product3d: headphones([
          { t: 0, azimuth: 388, elevation: 14, distance: 7, targetX: 0, targetY: 0.05, fov: 34, ease: "out" },
          { t: 2800, azimuth: 400, elevation: 12, distance: 6.2, targetX: 0, targetY: -0.05, fov: 34 },
        ]),
        layers: [
          { id: "nombre", type: "text", text: "AURA {One}", size: 11, weight: 800, color: "ink", highlight: "accent", tracking: 0.06, x: 0.5, y: 0.17, maxWidth: 0.9, reveal: "chars-rise", fromMs: 250, revealMs: 450, staggerMs: 55 },
          { id: "tag", type: "text", text: "Producto ficticio", size: 3.6, weight: 500, font: "body", color: "paper", x: 0.5, y: 0.8, opacity: 0.85 },
        ],
        cues: [{ atMs: 120, kind: "hit", gain: 0.8 }, { atMs: 500, kind: "chime", gain: 0.6 }],
        transitionOut: { kind: "fade", ms: 400, color: "bg" },
      },
    ],
    audio: { voice: "none", music: { kind: "minimal", bpm: 100, level: 0.45 }, sfx: true },
    captions: { enabled: false },
    notes: ["Producto ficticio: el nombre y el diseño son inventados para la prueba."],
  });
}


const PIZZA_STYLE = {
  palette: { bg: "#1d1a17", ink: "#fbf7f1", accent: "#e8492f", accent2: "#f4c15d", paper: "#fbf7f1" },
  fonts: { display: "Space Grotesk", body: "Inter" },
  provisional: true,
} as const;

const PADEL_STYLE = {
  palette: { bg: "#0b1424", ink: "#eaf0f7", accent: "#c6f432", accent2: "#5ec8ff", paper: "#eaf0f7" },
  fonts: { display: "Montserrat", body: "Inter" },
  provisional: true,
} as const;

const heading = (text: string, y: number, extra: Record<string, unknown> = {}) => ({ id: "titulo", type: "text", text, size: 6.2, weight: 700, color: "ink", x: 0.5, y, maxWidth: 0.86, reveal: "words-rise", revealMs: 450, staggerMs: 70, fromMs: 150, ...extra });

const closing = (accentWord: string) => ({
  id: "cierre",
  name: "Cierre",
  durationMs: 4500,
  background: { kind: "solid", colors: ["bg"] },
  layers: [
    { id: "marca", type: "text", text: "Ovante", size: 14, weight: 800, color: "ink", x: 0.5, y: 0.4, reveal: "chars-rise", revealMs: 500, staggerMs: 60, fromMs: 200 },
    { id: "linea", type: "shape", shape: "line", w: keys([0, 0], [700, 24, "out"]), h: 0.7, fill: "accent", x: 0.5, y: 0.47, glow: 10 },
    { id: "cta", type: "text", text: `Pedí tu {${accentWord}}`, size: 8, weight: 700, color: "ink", highlight: "accent", x: 0.5, y: 0.56, maxWidth: 0.86, reveal: "slide-left", revealMs: 500, fromMs: 900 },
    { id: "tag", type: "text", text: "Aplicación de demostración", size: 3.6, weight: 500, font: "body", color: "paper", x: 0.5, y: 0.9, opacity: 0.7 },
  ],
  narration: { text: "Pedí tu demostración con Ovante.", delayMs: 500 },
  cues: [{ atMs: 200, kind: "hit", gain: 0.8 }, { atMs: 900, kind: "pop", gain: 0.7 }],
  transitionIn: { kind: "fade", ms: 350, color: "bg" },
});

export function pizzeriaPlan(): StudioPlan {
  return StudioPlan.parse({
    title: "Sistema de pedidos para pizzerías (demo)",
    format: "vertical",
    logline: "El cliente pide desde el celular y la pizzería recibe el pedido al instante en la computadora, grabado funcionando.",
    style: PIZZA_STYLE,
    captures: [
      {
        id: "cliente",
        source: { demo: "pizzeria-cliente" },
        viewport: "phone",
        durationMs: 22000,
        steps: [
          { do: "wait", ms: 700 },
          { do: "click", text: "Agregar", nth: 1 },
          { do: "click", text: "Agregar", nth: 0 },
          { do: "click", text: "Ver pedido" },
          { do: "fill", label: "Tu nombre", value: "Martina", perCharMs: 60 },
          { do: "click", text: "Confirmar pedido" },
        ],
      },
      {
        id: "panel",
        source: { demo: "pizzeria-panel" },
        viewport: "desktop",
        durationMs: 22000,
        steps: [
          { do: "wait", ms: 6000 },
          { do: "click", text: "Pasar al horno" },
          { do: "wait", ms: 1500 },
          { do: "click", text: "Marcar listo" },
        ],
      },
    ],
    scenes: [
      {
        id: "gancho",
        name: "El problema",
        durationMs: 3200,
        background: { kind: "radial", colors: ["#2b2420", "bg"] },
        layers: [
          { id: "pregunta", type: "text", text: "¿Todavía anotás los {pedidos} a mano?", size: 10.5, weight: 800, color: "ink", highlight: "accent", x: 0.5, y: 0.4, maxWidth: 0.86, reveal: "words-rise", revealMs: 500, staggerMs: 90, fromMs: 150 },
          { id: "tag", type: "text", text: "Aplicación de demostración", size: 3.6, weight: 500, font: "body", color: "paper", x: 0.5, y: 0.9, opacity: 0.7 },
        ],
        narration: { text: "¿Todavía anotás los pedidos a mano?", delayMs: 250 },
        cues: [{ atMs: 150, kind: "hit", gain: 0.85 }],
        transitionOut: { kind: "wipe-left", ms: 350, color: "accent" },
      },
      {
        id: "cliente",
        name: "Pide desde el celular",
        durationMs: 8000,
        background: { kind: "radial", colors: ["#2b2420", "bg"] },
        layers: [
          heading("Tu cliente pide desde el celular", 0.07),
          { id: "celu", type: "device", device: "iphone", tone: "carbon", w: 44, screen: "capture:cliente", startFromMs: 300, x: 0.5, y: keys([0, 0.55, "out"], [700, 0.4]), scale: keys([0, 0.92], [700, 1, "out"]) },
        ],
        narration: { text: "Tu cliente elige sus pizzas desde el celular, y confirma en segundos.", delayMs: 250 },
        cues: [{ atMs: 100, kind: "whoosh", gain: 0.6 }, { atMs: 1900, kind: "click", gain: 0.5 }, { atMs: 3200, kind: "click", gain: 0.5 }, { atMs: 5000, kind: "click", gain: 0.5 }, { atMs: 7100, kind: "chime", gain: 0.6 }],
        transitionIn: { kind: "wipe-left", ms: 350, color: "accent" },
      },
      {
        id: "panel",
        name: "Llega a la computadora",
        durationMs: 6600,
        background: { kind: "radial", colors: ["#2b2420", "bg"] },
        layers: [
          heading("Y vos lo recibís al instante", 0.07),
          { id: "compu", type: "device", device: "macbook", tone: "carbon", w: 118, screen: "capture:panel", startFromMs: 8000, x: 0.5, y: 0.34, zoom: keys([0, 1], [900, 1, "inout"], [2000, 1.7, "inout"]), focusX: 0.3, focusY: 0.3, notifications: [{ fromMs: 600, toMs: 3200, app: "Pizzería Ejemplo", title: "Nuevo pedido", body: "2 pizzas · $21.000" }] },
          { id: "celu", type: "device", device: "iphone", tone: "carbon", w: 27, screen: "capture:cliente", startFromMs: 8000, x: 0.78, y: 0.56, rotate: 4 },
        ],
        narration: { text: "Y vos ves el pedido llegar al instante en tu computadora.", delayMs: 250 },
        cues: [{ atMs: 100, kind: "whoosh", gain: 0.6 }, { atMs: 700, kind: "chime", gain: 0.7 }],
        transitionIn: { kind: "fade", ms: 300, color: "bg" },
      },
      {
        id: "beneficio",
        name: "Todo en un lugar",
        durationMs: 3500,
        background: { kind: "radial", colors: ["#2b2420", "bg"] },
        layers: [
          { id: "frase", type: "text", text: "Todo en un solo {lugar}", size: 10, weight: 800, color: "ink", highlight: "accent2", x: 0.5, y: 0.42, maxWidth: 0.86, reveal: "words-rise", revealMs: 450, staggerMs: 90, fromMs: 150 },
          { id: "sub", type: "text", text: "Pedidos, estados y clientes", size: 5, weight: 500, font: "body", color: "paper", x: 0.5, y: 0.54, opacity: 0.85, reveal: "fade", fromMs: 800, revealMs: 500 },
        ],
        narration: { text: "Todo en un solo lugar, sin llamadas ni mensajes perdidos.", delayMs: 250 },
        cues: [{ atMs: 150, kind: "pop", gain: 0.7 }],
      },
      closing("demostración"),
    ],
    audio: { voice: "natural", music: { kind: "bright", bpm: 112, level: 0.35 }, sfx: true },
    captions: { enabled: true, style: "karaoke", position: "bottom" },
    notes: ["Aplicación de demostración con datos de fantasía: la pizzería y los pedidos no existen."],
  });
}

export function padelPlan(): StudioPlan {
  return StudioPlan.parse({
    title: "Sistema de reservas para clubes de pádel (demo)",
    format: "vertical",
    logline: "El jugador reserva una cancha desde el celular y el club la ve en su agenda al instante, grabado funcionando.",
    style: PADEL_STYLE,
    captures: [
      {
        id: "jugador",
        source: { demo: "padel-reservas" },
        viewport: "phone",
        durationMs: 20000,
        steps: [
          { do: "wait", ms: 800 },
          { do: "click", text: "20:00", nth: 1 },
          { do: "wait", ms: 700 },
          { do: "click", text: "Reservar" },
        ],
      },
      { id: "agenda", source: { demo: "padel-admin" }, viewport: "desktop", durationMs: 20000, steps: [{ do: "wait", ms: 500 }] },
    ],
    scenes: [
      {
        id: "gancho",
        name: "El problema",
        durationMs: 3200,
        background: { kind: "radial", colors: ["#16294a", "bg"] },
        layers: [
          { id: "pregunta", type: "text", text: "¿Todavía reservás canchas por {WhatsApp}?", size: 9.5, weight: 800, color: "ink", highlight: "accent", x: 0.5, y: 0.4, maxWidth: 0.86, reveal: "words-rise", revealMs: 500, staggerMs: 90, fromMs: 150 },
          { id: "tag", type: "text", text: "Aplicación de demostración", size: 3.6, weight: 500, font: "body", color: "paper", x: 0.5, y: 0.9, opacity: 0.7 },
        ],
        narration: { text: "¿Todavía reservás las canchas por WhatsApp?", delayMs: 250 },
        cues: [{ atMs: 150, kind: "hit", gain: 0.85 }],
        transitionOut: { kind: "wipe-up", ms: 350, color: "accent" },
      },
      {
        id: "jugador",
        name: "Reserva desde el celular",
        durationMs: 7000,
        background: { kind: "radial", colors: ["#16294a", "bg"] },
        layers: [
          heading("El jugador reserva en un toque", 0.07, { weight: 800 }),
          { id: "celu", type: "device", device: "iphone", tone: "carbon", w: 44, screen: "capture:jugador", startFromMs: 300, x: 0.5, y: keys([0, 0.55, "out"], [700, 0.4]) },
        ],
        narration: { text: "El jugador elige día, cancha y horario, y reserva en un toque.", delayMs: 250 },
        cues: [{ atMs: 100, kind: "whoosh", gain: 0.6 }, { atMs: 2500, kind: "click", gain: 0.5 }, { atMs: 4600, kind: "click", gain: 0.5 }, { atMs: 6000, kind: "chime", gain: 0.6 }],
        transitionIn: { kind: "wipe-up", ms: 350, color: "accent" },
      },
      {
        id: "agenda",
        name: "La agenda se actualiza",
        durationMs: 6600,
        background: { kind: "radial", colors: ["#16294a", "bg"] },
        layers: [
          heading("Y el club la ve al instante", 0.07, { weight: 800 }),
          { id: "compu", type: "device", device: "macbook", tone: "carbon", w: 118, screen: "capture:agenda", startFromMs: 6500, x: 0.5, y: 0.34, zoom: keys([0, 1], [900, 1, "inout"], [2000, 1.6, "inout"]), focusX: 0.6, focusY: 0.45 },
          { id: "celu", type: "device", device: "iphone", tone: "carbon", w: 27, screen: "capture:jugador", startFromMs: 6500, x: 0.78, y: 0.56, rotate: 4 },
        ],
        narration: { text: "Y el club ve la cancha ocupada en su agenda, al instante.", delayMs: 250 },
        cues: [{ atMs: 100, kind: "whoosh", gain: 0.6 }, { atMs: 700, kind: "chime", gain: 0.7 }],
        transitionIn: { kind: "fade", ms: 300, color: "bg" },
      },
      {
        id: "beneficio",
        name: "Menos llamadas",
        durationMs: 3500,
        background: { kind: "radial", colors: ["#16294a", "bg"] },
        layers: [
          { id: "frase", type: "text", text: "Más canchas {llenas}, menos llamadas", size: 9.5, weight: 800, color: "ink", highlight: "accent", x: 0.5, y: 0.42, maxWidth: 0.86, reveal: "words-rise", revealMs: 450, staggerMs: 90, fromMs: 150 },
        ],
        narration: { text: "Más canchas llenas y muchas menos llamadas.", delayMs: 250 },
        cues: [{ atMs: 150, kind: "pop", gain: 0.7 }],
      },
      closing("demostración"),
    ],
    audio: { voice: "natural", music: { kind: "pulse", bpm: 120, level: 0.35 }, sfx: true },
    captions: { enabled: true, style: "bold", position: "bottom" },
    notes: ["Aplicación de demostración con datos de fantasía: el club y las reservas no existen. No hay material real de una cancha (hace falta un banco de imágenes o un video propio)."],
  });
}

const REQUESTS: Record<SampleName, StudioRequest> = {
  logo: StudioRequest.parse({ request: "Hacé un video vertical de 12 segundos para Lorenzo+Juan: «Lorenzo» y «Juan» entran desde lados opuestos, el signo + los conecta y motiva el cambio de escena, y cerrá con «Lorenzo+Juan» legible durante dos segundos. Identidad visual propia, tipografía en movimiento y diseño sonoro.", format: "vertical", durationSeconds: 12, voice: "none", captions: false, music: "pulse" }),
  eclipse: StudioRequest.parse({ request: "Explicativo horizontal de 30 segundos: cómo se forma un eclipse solar, con el Sol, la Luna, la Tierra y la sombra en movimiento. Narración rioplatense y subtítulos. Aclará que el esquema está fuera de escala.", format: "horizontal", durationSeconds: 30, voice: "natural", captions: true }),
  product: StudioRequest.parse({ request: "Producto ficticio, vertical, 10 segundos: unos auriculares en 3D con un primer plano de textura, una vuelta de cámara y un cierre de producto. Cuidá luces, sombras y continuidad.", format: "vertical", durationSeconds: 10, voice: "none", captions: false }),
  pizzeria: StudioRequest.parse({ request: "Anuncio vertical de 25 segundos para vender un sistema digital de pedidos a pizzerías: un cliente compra desde el celular y el comerciante recibe el pedido en su computadora. Con voz argentina, subtítulos y cierre con llamado a pedir una demostración.", format: "vertical", durationSeconds: 25, voice: "natural", captions: true, music: "bright" }),
  padel: StudioRequest.parse({ request: "Anuncio vertical de 25 segundos para vender un sistema de reservas a clubes de pádel: el jugador reserva desde el celular y el club ve la cancha ocupada en su agenda. Estética deportiva, voz argentina, subtítulos dinámicos y cierre con llamado a pedir una demostración.", format: "vertical", durationSeconds: 25, voice: "natural", captions: true, music: "pulse" }),
  edit: StudioRequest.parse({ request: "Dejá el inicio igual y cambiá solo los últimos dos segundos para que diga Próximamente.", format: "vertical", voice: "none", captions: false }),
};

export function sampleRequest(name: SampleName): StudioRequest {
  return REQUESTS[name];
}

export function samplePlan(name: Exclude<SampleName, "edit">): StudioPlan {
  return { logo: logoPlan, eclipse: eclipsePlan, product: productPlan, pizzeria: pizzeriaPlan, padel: padelPlan }[name]();
}
