import { z } from "zod";
import { BoardMove, BoardNode, boardParts } from "./studio-board.js";

/** Shapes of the video studio: the plan a model writes, the owner's brand profile and the card in the chat. */

export const StudioFormat = z.enum(["vertical", "horizontal", "square"]);
export type StudioFormat = z.infer<typeof StudioFormat>;

export const STUDIO_SIZES: Record<StudioFormat, { width: number; height: number }> = {
  vertical: { width: 1080, height: 1920 },
  horizontal: { width: 1920, height: 1080 },
  square: { width: 1080, height: 1080 },
};
export const STUDIO_FPS = 30;
export const STUDIO_MAX_SECONDS = 180;

export const StudioStatus = z.enum(["queued", "planning", "draft", "voice", "render", "mix", "verify", "ready", "failed", "cancelled"]);
export type StudioStatus = z.infer<typeof StudioStatus>;

/** Statuses in which a worker is busy with the version. */
export const STUDIO_WORKING: readonly StudioStatus[] = ["planning", "voice", "render", "mix", "verify"];

const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "color en formato #rrggbb");
const Color = z.string().regex(/^(#[0-9a-fA-F]{6}|bg|ink|accent|accent2|paper|white|black|none)$/, "color #rrggbb o bg, ink, accent, accent2, paper, white, black, none");
const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,23}$/, "id en minúsculas, números y guiones");
const Ms = z.number().int().min(0).max(STUDIO_MAX_SECONDS * 1000);

export const Ease = z.enum(["linear", "in", "out", "inout", "back", "elastic", "expo", "bounce"]);
export type Ease = z.infer<typeof Ease>;

/** A value that moves: `t` is milliseconds from the start of the scene and `ease` shapes the way to the next key. */
export const Key = z.object({ t: Ms, v: z.number().finite(), ease: Ease.optional() });
export type Key = z.infer<typeof Key>;
export const Track = z.union([z.number().finite(), z.array(Key).min(1).max(14)]);
export type Track = z.infer<typeof Track>;

/** Moves a layer along a circle or ellipse: the planets and moons of a diagram. */
export const Orbit = z.object({
  cx: z.number().min(-1).max(2).describe("Centro, fracción del ancho"),
  cy: z.number().min(-1).max(2).describe("Centro, fracción del alto"),
  r: z.number().min(0).max(150).describe("Radio en % del lado corto"),
  squash: z.number().min(0.1).max(2).default(1).describe("Achatamiento vertical: 1 es un círculo"),
  fromDeg: z.number().min(-1440).max(1440),
  toDeg: z.number().min(-1440).max(1440),
  startMs: Ms.default(0),
  endMs: Ms,
  ease: Ease.default("inout"),
});

const Common = {
  id: Id,
  orbit: Orbit.optional().describe("Si lo tiene, x e y salen de la órbita"),
  fromMs: Ms.optional().describe("Desde cuándo existe en la escena (por defecto 0)"),
  toMs: Ms.optional().describe("Hasta cuándo existe (por defecto el final)"),
  atWord: z.string().trim().min(1).max(40).optional().describe("Una palabra de la narración de esta escena (tal cual se dice): la capa entra justo cuando se pronuncia y sus tiempos se corren con ella; fromMs y las claves de tiempo cuentan desde ese momento como si fuera el inicio de la capa"),
  x: Track.optional().describe("Posición horizontal del centro, de 0 (izquierda) a 1 (derecha); 0.5 es el centro"),
  y: Track.optional().describe("Posición vertical del centro, de 0 (arriba) a 1 (abajo)"),
  scale: Track.optional(),
  rotate: Track.optional().describe("Grados"),
  opacity: Track.optional().describe("0 a 1"),
};

export const TextReveal = z.enum(["none", "fade", "chars-rise", "words-rise", "typewriter", "pop", "slide-left", "slide-right", "blur-in"]);

export const TextLayer = z.object({
  ...Common,
  type: z.literal("text"),
  text: z.string().min(1).max(160),
  size: z.number().min(2).max(40).describe("Alto de letra en % del lado corto del cuadro: 3 es mínimo legible en un celular, 8 a 14 para títulos"),
  weight: z.number().int().min(300).max(900).default(700),
  font: z.enum(["display", "body"]).default("display"),
  color: Color.default("ink"),
  align: z.enum(["left", "center", "right"]).default("center"),
  tracking: z.number().min(-0.1).max(0.6).default(0).describe("Espacio entre letras en em"),
  uppercase: z.boolean().default(false),
  maxWidth: z.number().min(0.2).max(1).default(0.88).describe("Ancho máximo como fracción del ancho del cuadro"),
  reveal: TextReveal.default("none"),
  revealMs: Ms.default(500).describe("Cuánto dura la entrada"),
  staggerMs: Ms.default(40),
  shadow: z.boolean().default(false),
  outline: Color.optional(),
  wrap: z.boolean().default(true).describe("false deja el texto en una sola línea, aunque sea más ancho que el cuadro (carteles que corren)"),
  highlight: Color.default("accent").describe("Color de las letras entre llaves: «Lorenzo{+}Juan» pinta el + con este color"),
});

export const ShapeKind = z.enum(["rect", "circle", "ring", "line", "plus", "arrow", "star", "triangle", "polygon"]);

export const ShapeLayer = z.object({
  ...Common,
  type: z.literal("shape"),
  shape: ShapeKind,
  w: Track.describe("Ancho en % del lado corto"),
  h: Track.optional().describe("Alto en % del lado corto (por defecto igual al ancho; en line es el grosor)"),
  fill: Color.default("accent"),
  fill2: Color.optional().describe("Segundo color: arma un degradé radial o lineal"),
  gradient: z.enum(["linear", "radial"]).default("radial"),
  stroke: Color.optional(),
  strokeWidth: z.number().min(0).max(30).default(0).describe("Grosor del borde en % del lado corto ×10"),
  radius: z.number().min(0).max(50).default(0).describe("Esquinas redondeadas en % del lado corto"),
  points: z.array(z.tuple([z.number().min(-1).max(1), z.number().min(-1).max(1)])).min(3).max(24).optional().describe("Vértices de un polygon, de -1 a 1 sobre su caja"),
  glow: z.number().min(0).max(80).default(0).describe("Resplandor en px"),
  progress: Track.optional().describe("0 a 1: cuánto del trazo o del arco se dibuja (ring, line, arrow)"),
  blur: z.number().min(0).max(80).default(0),
});

export const PathLayer = z.object({
  ...Common,
  type: z.literal("path"),
  d: z.string().regex(/^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\s-]+$/).max(1200).describe("Trazo SVG en una caja de 0 a 100"),
  size: z.number().min(2).max(160).describe("Tamaño de la caja en % del lado corto"),
  stroke: Color.default("ink"),
  fill: Color.default("none"),
  strokeWidth: z.number().min(0.2).max(12).default(2),
  progress: Track.optional().describe("0 a 1: cuánto del trazo se dibuja"),
  glow: z.number().min(0).max(80).default(0),
});

export const ImageLayer = z.object({
  ...Common,
  type: z.literal("image"),
  attachmentId: z.uuid().describe("Foto adjunta o logo del perfil"),
  w: z.number().min(2).max(200).describe("Ancho en % del lado corto"),
  h: z.number().min(2).max(200).optional().describe("Alto en % del lado corto; sin él conserva la proporción"),
  fit: z.enum(["cover", "contain"]).default("contain"),
  radius: z.number().min(0).max(50).default(0),
});

export const ClipLayer = z.object({
  ...Common,
  type: z.literal("clip"),
  attachmentId: z.uuid(),
  w: z.number().min(2).max(200),
  h: z.number().min(2).max(200),
  startFromMs: Ms.default(0),
  fit: z.enum(["cover", "contain"]).default("cover"),
  radius: z.number().min(0).max(50).default(0),
});

export const DeviceKind = z.enum(["iphone", "android", "tablet", "macbook", "monitor", "browser"]);
export type DeviceKind = z.infer<typeof DeviceKind>;

export const DeviceTone = z.enum(["carbon", "espresso", "crema", "arena"]);

export const DeviceNotification = z.object({
  fromMs: Ms,
  toMs: Ms,
  app: z.string().trim().min(1).max(24),
  title: z.string().trim().min(1).max(40),
  body: z.string().trim().max(80).default(""),
});

export const DeviceLayer = z.object({
  ...Common,
  type: z.literal("device"),
  device: DeviceKind,
  tone: DeviceTone.default("carbon"),
  w: z.number().min(5).max(260).describe("Ancho del dispositivo en % del lado corto del cuadro (un celular de pie: 38 a 60; una computadora: 90 a 160)"),
  screen: z.string().min(1).max(60).optional().describe("Qué se ve en la pantalla: el attachmentId de una foto o un video, o «capture:<id>» de una captura del plan"),
  startFromMs: Ms.default(0).describe("Qué milisegundo de la grabación se ve cuando la escena empieza; la grabación avanza al ritmo del video"),
  zoom: Track.optional().describe("Zoom adentro de la pantalla (1 = pantalla entera, 2 = el doble)"),
  focusX: Track.optional().describe("Hacia qué punto de la pantalla se acerca el zoom, de 0 a 1 (por defecto 0.5)"),
  focusY: Track.optional(),
  notifications: z.array(DeviceNotification).max(4).default([]).describe("Avisos que entran por arriba de un celular o computadora"),
  shadow: z.boolean().default(true),
  statusBar: z.boolean().default(true).describe("Hora y batería en los celulares"),
});

/** A composition that arranges itself inside what is visible, whatever the format: the usual way to put words, pictures, screens and drawings together. */
export const BoardLayer = z.object({
  ...Common,
  type: z.literal("board"),
  root: BoardNode.describe("El contenido: se acomoda y se achica solo hasta entrar en la zona visible"),
  back: BoardNode.optional().describe("Lo que llena el cuadro por detrás, de borde a borde: una foto o un draw con la caja del cuadro"),
  camera: z.array(BoardMove).max(8).optional().describe("x e y en fracción del cuadro"),
  reach: z.enum(["safe", "full"]).optional().describe("full deja que un dibujo o una foto siga hacia abajo en un video vertical; solo si ahí no hay nada que leer"),
});
export type BoardLayer = z.infer<typeof BoardLayer>;

export const Layer = z.discriminatedUnion("type", [TextLayer, ShapeLayer, PathLayer, ImageLayer, ClipLayer, DeviceLayer, BoardLayer]);
export type Layer = z.infer<typeof Layer>;

export const Background = z.object({
  kind: z.enum(["solid", "linear", "radial"]).default("solid"),
  colors: z.array(Color).min(1).max(3).default(["bg"]),
  angle: z.number().min(0).max(360).default(180),
  stars: z.number().int().min(0).max(400).default(0).describe("Estrellas fijas de fondo"),
  grain: z.number().min(0).max(1).default(0),
});

export const SfxKind = z.enum(["whoosh", "hit", "pop", "riser", "click", "shimmer", "boom", "tick", "swell", "chime", "snap"]);
export type SfxKind = z.infer<typeof SfxKind>;
export const Cue = z.object({ atMs: Ms, atWord: z.string().trim().min(1).max(40).optional().describe("Una palabra de la narración: el efecto suena cuando se dice (reemplaza a atMs)"), kind: SfxKind, gain: z.number().min(0).max(1).default(0.8), pan: z.number().min(-1).max(1).default(0) });

export const Transition = z.object({
  kind: z.enum(["cut", "fade", "flash", "wipe-left", "wipe-right", "wipe-up", "iris"]),
  ms: z.number().int().min(80).max(1500).default(400),
  color: Color.default("accent"),
  x: z.number().min(0).max(1).default(0.5).describe("Centro del iris"),
  y: z.number().min(0).max(1).default(0.5),
});

export const CameraKey = z.object({
  t: Ms,
  azimuth: z.number().min(-720).max(720).describe("Grados alrededor del producto; 0 de frente"),
  elevation: z.number().min(-10).max(80),
  distance: z.number().min(1.2).max(14).describe("Distancia en unidades del modelo; 2 es un primer plano, 7 un plano general"),
  targetX: z.number().min(-3).max(3).default(0),
  targetY: z.number().min(-3).max(3).default(0),
  fov: z.number().min(15).max(80).default(34),
  ease: Ease.optional(),
});

export const Product3d = z.object({
  model: z.enum(["headphones"]),
  body: Color.default("#1b1d26").describe("Color de la carcasa"),
  accent: Color.default("accent").describe("Color de los detalles"),
  metal: Color.default("#c9ccd6"),
  light: z.enum(["studio", "soft", "dramatic"]).default("studio"),
  camera: z.array(CameraKey).min(2).max(10),
  turntable: Track.optional().describe("Giro del modelo sobre sí mismo en grados"),
  floor: z.boolean().default(true),
  texture: z.enum(["leather", "knit", "carbon", "smooth"]).default("leather"),
});

/** How the whole video is told: each profile sets the voice's acting and how the script is written. */
export const VoiceProfile = z.enum(["conversacional", "comercial", "energico", "institucional", "premium", "storytelling", "explicativo", "tecnologico", "emocional", "minimalista"]);
export type VoiceProfile = z.infer<typeof VoiceProfile>;

/** The intention of one stretch of the narration; it directs the voice and is never read out or shown. */
export const VoiceTone = z.enum(["cercano", "curioso", "entusiasta", "confiado", "serio", "calido", "sorprendido", "complice"]);
export type VoiceTone = z.infer<typeof VoiceTone>;

export const SceneNarration = z.object({
  text: z.string().trim().min(1).max(500).describe("Lo que se dice en esta escena, en español rioplatense"),
  delayMs: Ms.default(250).describe("Cuándo empieza a hablar dentro de la escena"),
  holdMs: z.number().int().min(0).max(4000).optional().describe("Aire después de la frase, con la imagen y la música siguiendo, para que se llegue a ver o leer lo que hay en pantalla"),
  tone: VoiceTone.optional().describe("Intención de este tramo, solo cuando cambia respecto del perfil de voz (dos o tres escenas por video como mucho)"),
  take: z.number().int().min(1).max(50).optional().describe("Lo maneja el servidor: qué toma de voz se usa"),
});

export type Transition = z.infer<typeof Transition>;
export type Product3d = z.infer<typeof Product3d>;
export type Cue = z.infer<typeof Cue>;

export const Scene = z.object({
  id: Id,
  name: z.string().trim().min(1).max(60),
  durationMs: z.number().int().min(500).max(60_000),
  background: Background.default({ kind: "solid", colors: ["bg"], angle: 180, stars: 0, grain: 0 }),
  layers: z.array(Layer).max(48).default([]),
  product3d: Product3d.optional(),
  camera: z
    .object({ zoom: Track.optional(), panX: Track.optional(), panY: Track.optional(), rotate: Track.optional() })
    .optional()
    .describe("Cámara 2D: mueve y acerca todas las capas juntas"),
  narration: SceneNarration.optional(),
  cues: z.array(Cue).max(24).default([]),
  transitionIn: Transition.optional(),
  transitionOut: Transition.optional(),
  captions: z.boolean().optional().describe("Fuerza subtítulos prendidos o apagados en esta escena"),
});
export type Scene = z.infer<typeof Scene>;

export const StudioPalette = z.object({ bg: Hex, ink: Hex, accent: Hex, accent2: Hex, paper: Hex });
export type StudioPalette = z.infer<typeof StudioPalette>;

export const StudioFont = z.enum(["Abril Fatface", "Alfa Slab One", "Anton", "Archivo", "Archivo Black", "Barlow Condensed", "Bebas Neue", "Big Shoulders Display", "Bodoni Moda", "Bricolage Grotesque", "Bungee", "Caveat", "Cinzel", "Cormorant Garamond", "DM Sans", "DM Serif Display", "EB Garamond", "Figtree", "Fraunces", "Geist", "IBM Plex Sans", "Instrument Sans", "Instrument Serif", "Inter", "JetBrains Mono", "Josefin Sans", "Jost", "Karla", "Lato", "Libre Baskerville", "Lilita One", "Lora", "Manrope", "Montserrat", "Newsreader", "Nunito", "Oswald", "Outfit", "Playfair Display", "Plus Jakarta Sans", "Poppins", "Righteous", "Rubik", "Sora", "Source Sans 3", "Space Grotesk", "Space Mono", "Syne", "Teko", "Unbounded", "Work Sans"]);
export type StudioFont = z.infer<typeof StudioFont>;

export const StudioStyle = z.object({
  palette: StudioPalette,
  fonts: z.object({ display: StudioFont, body: StudioFont }),
  /** True while there is no brand material: the style is a placeholder the owner can edit. */
  provisional: z.boolean().default(false),
  logoAttachmentId: z.uuid().optional(),
});
export type StudioStyle = z.infer<typeof StudioStyle>;

export const MusicKind = z.enum(["none", "pulse", "ambient", "tension", "bright", "minimal"]);
export type MusicKind = z.infer<typeof MusicKind>;

export const StudioVoice = z.enum(["natural", "jarvis", "none"]);
export type StudioVoice = z.infer<typeof StudioVoice>;

export const CaptionStyle = z.enum(["bold", "clean", "karaoke", "editorial", "word", "accent", "premium", "cine"]);
export type CaptionStyle = z.infer<typeof CaptionStyle>;

export const DemoApp = z.enum(["pizzeria-cliente", "pizzeria-panel", "padel-reservas", "padel-admin"]);
export type DemoApp = z.infer<typeof DemoApp>;

const Target = {
  text: z.string().trim().min(1).max(80).optional().describe("Texto visible del elemento (botón, enlace, tarjeta)"),
  label: z.string().trim().min(1).max(80).optional().describe("Etiqueta o placeholder de un campo"),
  selector: z.string().trim().min(1).max(120).optional().describe("Selector CSS, solo si el texto no alcanza"),
};

export const CaptureStep = z.discriminatedUnion("do", [
  z.object({ do: z.literal("wait"), ms: z.number().int().min(100).max(8000) }),
  z.object({ do: z.literal("click"), ...Target, nth: z.number().int().min(0).max(20).default(0) }),
  z.object({ do: z.literal("hover"), ...Target }),
  z.object({ do: z.literal("fill"), ...Target, value: z.string().max(80), perCharMs: z.number().int().min(20).max(250).default(70) }),
  z.object({ do: z.literal("press"), key: z.enum(["Enter", "Tab", "Escape", "ArrowDown", "ArrowUp"]) }),
  z.object({ do: z.literal("scroll"), by: z.number().int().min(-4000).max(4000).describe("Píxeles hacia abajo (negativo, hacia arriba)"), ms: z.number().int().min(200).max(6000).default(1200) }),
]);
export type CaptureStep = z.infer<typeof CaptureStep>;

/** A real run of a web app, recorded in a browser: what the device mockups show. */
export const Capture = z.object({
  id: Id,
  source: z.union([z.object({ demo: DemoApp }), z.object({ url: z.url().max(400) })]),
  viewport: z.enum(["phone", "desktop"]),
  steps: z.array(CaptureStep).max(40).default([]),
  durationMs: z.number().int().min(1500).max(45_000).describe("Cuánto dura la grabación; los pasos corren al principio y después se queda mirando"),
});
export type Capture = z.infer<typeof Capture>;

/** Remarks for the owner, cut to fit: one that is too long never throws a whole video away. */
const remarks = (count: number, chars: number) =>
  z
    .array(z.string().overwrite((note) => note.slice(0, chars)))
    .overwrite((notes) => notes.slice(0, count))
    .default([]);

export const StudioPlan = z.object({
  title: z.string().trim().min(1).max(80),
  format: StudioFormat,
  logline: z.string().trim().max(300).default("").describe("De qué trata el video, en una oración"),
  style: StudioStyle,
  scenes: z.array(Scene).min(1).max(30),
  captures: z.array(Capture).max(4).default([]).describe("Grabaciones de aplicaciones reales; todas arrancan juntas"),
  audio: z.object({
    voice: StudioVoice.default("none"),
    profile: VoiceProfile.default("conversacional").describe("Cómo está contado todo el video"),
    music: z
      .object({
        kind: MusicKind.default("none"),
        bpm: z.number().int().min(60).max(180).default(110),
        level: z.number().min(0).max(1).default(0.5),
        query: z.string().trim().min(3).max(100).optional().describe("Título exacto de una canción de la biblioteca del estudio, o palabras que la describan; el tema y el artista cuando el dueño pidió una canción conocida"),
        free: z.boolean().default(true).describe("true: música de la biblioteca, con licencia para uso comercial. false solo si el dueño pidió una canción conocida"),
      })
      .default({ kind: "none", bpm: 110, level: 0.5, free: true }),
    sfx: z.boolean().default(true),
  }),
  captions: z.object({ enabled: z.boolean().default(false), style: CaptionStyle.default("bold"), position: z.enum(["bottom", "center", "top"]).default("bottom") }).default({ enabled: false, style: "bold", position: "bottom" }),
  notes: remarks(8, 200).describe("Avisos para el dueño: qué quedó limitado o qué se supuso. Hasta 8, de 200 caracteres cada uno"),
});
export type StudioPlan = z.infer<typeof StudioPlan>;

/** What the owner asked for; the planner turns it into a plan. */
export const StudioRequest = z.object({
  request: z.string().trim().min(3).max(4000).describe("El pedido del dueño con sus palabras"),
  format: StudioFormat.optional(),
  durationSeconds: z.number().min(3).max(STUDIO_MAX_SECONDS).optional(),
  voice: StudioVoice.optional(),
  voiceId: z.string().regex(/^[A-Za-z0-9]{10,40}$/).optional().describe("Voz de ElevenLabs distinta de la de JARVIS, elegida por quien pide el video"),
  voiceProfile: VoiceProfile.optional().describe("Cómo se cuenta el video, si quien lo pide lo eligió"),
  client: z.string().trim().min(1).max(60).optional().describe("Cliente para el que es el video: usa también sus pronunciaciones"),
  captions: z.boolean().optional(),
  music: MusicKind.optional(),
  reviewFirst: z.boolean().default(false).describe("Armar el guion y esperar el visto bueno antes de renderizar"),
  attachmentIds: z.array(z.uuid()).max(12).default([]),
  apps: z.array(z.object({ name: z.string().trim().min(1).max(60), url: z.url().max(400) })).max(3).optional().describe("Aplicaciones públicas del dueño que se pueden grabar funcionando"),
  useBrand: z.boolean().default(true),
});
export type StudioRequest = z.infer<typeof StudioRequest>;

/** The profile of a brand the studio applies to every video: logo, colors, fonts, tone and approved examples. */
export const StudioBrand = z.object({
  name: z.string().trim().min(1).max(60),
  logoAttachmentId: z.uuid().optional(),
  palette: StudioPalette.partial().optional(),
  fonts: z.object({ display: StudioFont.optional(), body: StudioFont.optional() }).optional(),
  tone: z.string().trim().max(600).optional(),
  facts: z.array(z.string().trim().max(200)).max(20).default([]).describe("Datos confirmados del proyecto; solo estos se pueden usar en los videos"),
  examples: z.array(z.object({ title: z.string().trim().max(80), note: z.string().trim().max(300).optional(), attachmentId: z.uuid().optional() })).max(10).default([]),
});
export type StudioBrand = z.infer<typeof StudioBrand>;

export const StudioCard = z.object({
  kind: z.literal("studio"),
  studioId: z.uuid(),
  version: z.number().int().positive(),
  title: z.string().max(80),
  format: StudioFormat,
  status: StudioStatus,
  held: z.boolean().optional().describe("Terminado pero sin pasar su propia revisión: espera a una persona"),
  stage: z.string().max(80),
  progress: z.number().min(0).max(1),
  durationMs: z.number().int().nonnegative().optional(),
  scenes: z.array(z.object({ id: z.string(), name: z.string().max(60), durationMs: z.number().int(), reused: z.boolean().optional() })).max(30).default([]),
  files: z.object({ full: z.uuid().optional(), light: z.uuid().optional(), thumbnail: z.uuid().optional(), srt: z.uuid().optional(), size: z.number().int().optional() }),
  notes: remarks(10, 300),
  error: z.string().max(400).optional(),
  updatedAt: z.string().max(40),
});
export type StudioCard = z.infer<typeof StudioCard>;

/** The files a layer shows: attachment ids, or `capture:<id>` for a recording of the plan. */
export function layerSources(layer: Layer): string[] {
  if (layer.type === "image" || layer.type === "clip") return [layer.attachmentId];
  if (layer.type === "device") return layer.screen ? [layer.screen] : [];
  if (layer.type === "board") return boardParts(layer).flatMap((part) => (part.k === "image" ? [part.attachmentId] : []));
  return [];
}
