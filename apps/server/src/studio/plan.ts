import { createHash } from "node:crypto";
import { layerSources, nameParts, STUDIO_FPS, STUDIO_MAX_SECONDS, STUDIO_SIZES, type BoardLayer, type BoardNode, type Layer, type Scene, type StudioBrand, type StudioPlan, type StudioRequest, type StudioStyle } from "@jarvis/contracts";
import { bandConflicts, boardTimes, contrastRatio, fillerBands, layerBox, lostMoments, outsideSafeArea, resolveColor, sceneClashes, type SceneWord } from "@jarvis/video/studio";
import { isBoard, layerTexts } from "./layer-texts.js";

/** The look used while a brand has no material: plain, dark and editable, with nothing claimed about the project. */
export const PROVISIONAL_STYLE: StudioStyle = {
  palette: { bg: "#101114", ink: "#f4f1ea", accent: "#ff6b3d", accent2: "#3dd6c6", paper: "#f4f1ea" },
  fonts: { display: "Space Grotesk", body: "Inter" },
  provisional: true,
};

export function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

export function frameMs(ms: number, fps = STUDIO_FPS): number {
  return Math.round((Math.round((ms / 1000) * fps) / fps) * 1000);
}

export function frameCount(ms: number, fps = STUDIO_FPS): number {
  return Math.max(1, Math.round((ms / 1000) * fps));
}

/** The style of a brand over the provisional one: each field the brand sets replaces the placeholder. */
export function styleFromBrand(brand: StudioBrand | undefined): StudioStyle {
  if (!brand) return PROVISIONAL_STYLE;
  const palette = { ...PROVISIONAL_STYLE.palette, ...(brand.palette ?? {}) };
  const customized = Boolean(brand.palette && Object.keys(brand.palette).length > 0) || Boolean(brand.fonts?.display) || Boolean(brand.logoAttachmentId);
  return {
    palette,
    fonts: { display: brand.fonts?.display ?? PROVISIONAL_STYLE.fonts.display, body: brand.fonts?.body ?? PROVISIONAL_STYLE.fonts.body },
    provisional: !customized,
    ...(brand.logoAttachmentId ? { logoAttachmentId: brand.logoAttachmentId } : {}),
  };
}

/** Durations on whole frames, transitions that fit, cues and layers inside the scene. */
export function normalizePlan(plan: StudioPlan): StudioPlan {
  const seen = new Set<string>();
  const scenes = plan.scenes.map((scene, index) => {
    let id = scene.id;
    while (seen.has(id)) id = `${scene.id.slice(0, 20)}-${index + 1}`;
    seen.add(id);
    const durationMs = frameMs(scene.durationMs);
    const limit = (transition: Scene["transitionIn"]) => (transition ? { ...transition, ms: Math.min(transition.ms, Math.floor(durationMs / 2)) } : undefined);
    const transitionIn = limit(scene.transitionIn);
    const transitionOut = limit(scene.transitionOut);
    return {
      ...scene,
      id,
      durationMs,
      cues: scene.cues.filter((cue) => cue.atMs < durationMs),
      layers: scene.layers.map((layer) => ({ ...(isBoard(layer) ? nameParts(layer) : layer), ...(layer.toMs !== undefined ? { toMs: Math.min(layer.toMs, durationMs) } : {}) }) as Layer),
      ...(transitionIn ? { transitionIn } : { transitionIn: undefined }),
      ...(transitionOut ? { transitionOut } : { transitionOut: undefined }),
    } as Scene;
  });
  return { ...plan, scenes };
}

/** The owner's explicit choices win over what the planner wrote. */
export function applyRequest(plan: StudioPlan, request: StudioRequest): StudioPlan {
  return {
    ...plan,
    format: request.format ?? plan.format,
    audio: {
      ...plan.audio,
      ...(request.voice ? { voice: request.voice } : {}),
      ...(request.voiceProfile ? { profile: request.voiceProfile } : {}),
      music: { ...plan.audio.music, ...(request.music ? { kind: request.music } : {}) },
    },
    captions: { ...plan.captions, enabled: request.captions ?? (plan.captions.enabled || (plan.audio.voice !== "none" && !/sin subt[ií]tulos/i.test(request.request))) },
  };
}

export function totalMs(plan: StudioPlan): number {
  return plan.scenes.reduce((sum, scene) => sum + scene.durationMs, 0);
}

export interface PlanIssues {
  errors: string[];
  warnings: string[];
  /** Layers that stand where the captions go; the planner is asked to move them, and only warned on its last try. */
  band: string[];
}

function restingValue(track: Layer["x"]): number | undefined {
  if (track === undefined) return undefined;
  return typeof track === "number" ? track : [...track].sort((a, b) => a.t - b.t).at(-1)?.v;
}

const MIN_CONTRAST = 3;
const MAX_PHONE_ZOOM = 1.1;

function highest(track: Layer["x"]): number {
  return typeof track === "number" ? track : Math.max(1, ...(track ?? []).map((key) => key.v));
}

/** The color right behind a text once everything is in place; nothing when it is over a picture or a device, which the visual review judges. */
function behind(scene: Scene, layer: Layer, plan: StudioPlan): string | undefined {
  const { width, height } = STUDIO_SIZES[plan.format];
  const at = Math.max(0, Math.min(scene.durationMs, layer.toMs ?? scene.durationMs) - 1);
  const own = layerBox(layer, at, width, height);
  if (!own) return undefined;
  const x = own.x + own.w / 2;
  const y = own.y + own.h / 2;
  for (const other of scene.layers.slice(0, scene.layers.indexOf(layer)).reverse()) {
    if (other.type === "text" || other.type === "path") continue;
    const box = layerBox(other, at, width, height);
    if (!box || x < box.x || x > box.x + box.w || y < box.y || y > box.y + box.h) continue;
    if (other.type !== "shape") return undefined;
    if (other.shape === "line" || other.shape === "ring" || other.fill === "none") continue;
    return resolveColor(other.fill, plan.style.palette);
  }
  return resolveColor(scene.background.colors[0] ?? "bg", plan.style.palette);
}

const SPOKEN_CHARS_PER_SECOND = 17;
const MIN_READING_MS = 1800;
const MAX_SILENCE = 0.3;
/** The longest air after a phrase that still sounds like one person telling something. */
const MAX_HOLD_MS = 1000;

/** How long each scene will last once it is recorded: a narrated one lasts what its phrase takes plus the air it asks for. */
function expectedScenes(plan: StudioPlan): number[] {
  return plan.scenes.map((scene, index) => {
    if (plan.audio.voice === "none" || !scene.narration) return scene.durationMs;
    const spoken = (scene.narration.text.length / SPOKEN_CHARS_PER_SECOND) * 1000 + (scene.narration.holdMs ?? 0);
    return plan.scenes[index + 1]?.narration ? spoken : Math.max(spoken, scene.durationMs);
  });
}

const expectedMs = (plan: StudioPlan): number => expectedScenes(plan).reduce((sum, ms) => sum + ms, 0);

/** Where a layer ends once in place, in the numbers a plan is written in, so the correction does not have to guess. */
function reaches(scene: Scene, id: string, size: { width: number; height: number }): string {
  const layer = scene.layers.find((item) => item.id === id);
  const box = layer && layerBox(layer, Math.max(0, Math.min(scene.durationMs, layer.toMs ?? scene.durationMs) - 1), size.width, size.height);
  return box ? `, porque ocupa de y ${(box.y / size.height).toFixed(2)} a ${((box.y + box.h) / size.height).toFixed(2)}` : "";
}

/** The longest a scene may go on without anything happening in it. */
export const MAX_IDLE_MS = 5000;
const QUICK_MOVE_MS = 1500;

/** The instants of the quick moves of a set of animated values; a slow drift is not something that happens. */
function moves(values: object): number[] {
  return Object.values(values).flatMap((track) => {
    if (!Array.isArray(track)) return [];
    const keys = track as { t?: number; v?: number }[];
    return keys.slice(1).flatMap((key, i) => {
      const before = keys[i]!;
      return key.t !== undefined && before.t !== undefined && key.v !== before.v && key.t - before.t <= QUICK_MOVE_MS ? [before.t, key.t] : [];
    });
  });
}

const spokenAt = (scene: Scene, word: string): number | undefined => {
  const at = scene.narration?.text.toLowerCase().indexOf(word.toLowerCase()) ?? -1;
  return at < 0 ? undefined : (scene.narration?.delayMs ?? 0) + (at / SPOKEN_CHARS_PER_SECOND) * 1000;
};

/** About when each word of a scene will be said, before it is recorded. */
function expectedWords(scene: Scene): SceneWord[] {
  const { text, delayMs } = scene.narration ?? { text: "", delayMs: 0 };
  const at = (index: number) => delayMs + (index / SPOKEN_CHARS_PER_SECOND) * 1000;
  return [...text.matchAll(/\S+/g)].map((match) => ({ text: match[0], fromMs: at(match.index), toMs: at(match.index + match[0].length) }));
}

/** The longest stretch of a scene where nothing enters, leaves, changes or moves; a slow zoom over a still picture counts as nothing. */
export function longestIdle(scene: Scene, durationMs: number, words?: readonly SceneWord[]): number {
  if (scene.product3d || scene.layers.some((layer) => layer.type === "clip" || (layer.type === "device" && layer.screen))) return 0;
  const starts = scene.layers.map((layer) => (!words && layer.atWord ? (spokenAt(scene, layer.atWord) ?? layer.fromMs) : layer.fromMs) ?? 0);
  const events = [...starts, ...scene.layers.flatMap((layer) => [...(layer.toMs === undefined ? [] : [layer.toMs]), ...moves(layer)]), ...moves(scene.camera ?? {}), ...scene.layers.filter(isBoard).flatMap((board) => boardTimes(board, words ?? expectedWords(scene)))];
  const times = [0, ...events.filter((ms) => ms > 0 && ms < durationMs).toSorted((a, b) => a - b), durationMs];
  return Math.max(...times.slice(1).map((ms, i) => ms - times[i]!));
}

/** The words of a board that do not stand out from the box that holds them; over a picture the visual review judges. */
function faintTexts(node: BoardNode, behind: string | undefined, plan: StudioPlan): string[] {
  const color = (token: string) => resolveColor(token, plan.style.palette);
  const own = "bg" in node && node.bg && node.bg !== "none" ? color(node.bg) : behind;
  if (node.k === "text" && own) return contrastRatio(color(node.color ?? "ink"), own) < MIN_CONTRAST ? [node.t] : [];
  if (!("items" in node) || node.k === "draw") return [];
  const painted = node.k === "stack" && node.items.some((item) => item.k === "draw" || item.k === "image");
  return node.items.flatMap((item) => faintTexts(item, painted ? undefined : own, plan));
}

function boardWarnings(scene: Scene, board: BoardLayer, plan: StudioPlan): string[] {
  const lost = scene.narration && plan.audio.voice !== "none" ? lostMoments(board, expectedWords(scene)) : lostMoments(board, []);
  const base = board.back || scene.layers[0] !== board ? undefined : resolveColor(scene.background.colors[0] ?? "bg", plan.style.palette);
  return [
    ...lost.map((word) => `«${board.id}» espera la palabra «${word}», que no se dice en esa escena: usá una palabra exacta de su narración o milisegundos.`),
    ...faintTexts(board.root, base, plan).map((text) => `«${text.slice(0, 40)}» tiene poco contraste con lo que tiene detrás.`),
  ];
}

const DEMO_SHOWS = { pizzeria: ["precio", "plazo"], padel: ["precio", "horario"] } as const;

/** What the request forbids and a demo application shows in its own fixed texts. */
function forbiddenInDemo(demo: string, request: string): string[] {
  const banned = [...request.toLowerCase().matchAll(/(?:^|[^\p{L}])(?:sin|no aparece|no muestres|no mostrar)\s[^.;\n]{0,100}/gu)].map((match) => match[0]).join(" ");
  return DEMO_SHOWS[demo.startsWith("padel") ? "padel" : "pizzeria"].filter((word) => banned.includes(word));
}

/** Whether a plan follows the layout of every new vertical video: captions on top and nothing that matters where the networks cover an ad. */
export const madeForAds = (plan: StudioPlan): boolean => plan.format === "vertical" && plan.captions.position === "top";

/** Checks a plan before it is rendered: what would break, and what would look bad on a phone. */
export function planIssues(plan: StudioPlan, attachments?: { has(id: string): boolean }, request?: StudioRequest): PlanIssues {
  const errors: string[] = [];
  const warnings: string[] = [];
  const total = expectedMs(plan);
  if (total > STUDIO_MAX_SECONDS * 1000) errors.push(`El video dura ${Math.round(total / 1000)} s y el máximo es ${STUDIO_MAX_SECONDS} s.`);
  if (request?.durationSeconds && Math.abs(total / 1000 - request.durationSeconds) > Math.max(1.5, request.durationSeconds * 0.15)) {
    warnings.push(`Pediste ${request.durationSeconds} s y va a durar unos ${(total / 1000).toFixed(1)} s${plan.audio.voice === "none" ? "" : " (en las escenas narradas manda lo que tarda la frase más su narration.holdMs, no durationMs)"}.`);
  }
  const silence = plan.audio.voice === "none" ? 0 : plan.scenes.reduce((sum, scene) => sum + (scene.narration?.holdMs ?? 0), 0);
  if (silence > total * MAX_SILENCE) {
    warnings.push(`Hay demasiado silencio: la voz calla ${(silence / 1000).toFixed(1)} s de ${(total / 1000).toFixed(1)}. Escribí más guion con algo concreto que contar (otro paso, un ejemplo, un beneficio) en vez de estirar narration.holdMs; si el pedido da el guion textual, no lo cambies y hacé el video más corto.`);
  }
  for (const [index, scene] of plan.scenes.entries()) {
    if (plan.audio.voice !== "none" && plan.scenes[index + 1]?.narration && (scene.narration?.holdMs ?? 0) > MAX_HOLD_MS) warnings.push(`Escena «${scene.id}»: la voz se corta demasiado (narration.holdMs ${scene.narration!.holdMs}): dejalo en ${MAX_HOLD_MS} o menos y, si falta duración, contá algo más.`);
  }
  for (const [index, ms] of expectedScenes(plan).entries()) {
    const scene = plan.scenes[index]!;
    const idle = longestIdle(scene, ms);
    if (idle > MAX_IDLE_MS) warnings.push(`Escena «${scene.id}»: pasan ${(idle / 1000).toFixed(1)} s sin que ocurra nada: partila en dos o hacé que algo entre, cambie o se marque con lo que se va diciendo. Un acercamiento lento no alcanza.`);
    if (ms < MIN_READING_MS && scene.narration && scene.layers.some((layer) => layerTexts(layer).length > 0)) warnings.push(`Escena «${scene.id}»: pasa muy rápido (${(ms / 1000).toFixed(1)} s) para leer lo que muestra: sumale narration.holdMs o unila con otra.`);
  }
  const frame = STUDIO_SIZES[plan.format];
  for (const scene of plan.scenes) for (const clash of sceneClashes(scene, frame.width, frame.height).slice(0, 4)) warnings.push(`Escena «${scene.id}»: ${clash}.`);
  for (const scene of plan.scenes) for (const text of outsideSafeArea(scene, frame.width, frame.height, madeForAds(plan)).slice(0, 4)) warnings.push(`Escena «${scene.id}»: «${text.slice(0, 40)}» queda fuera de la zona segura (contando la cámara): la interfaz de la red lo tapa.${madeForAds(plan) ? " Lo que se lee va entre y 0.15 y 0.65 y entre x 0.1 y 0.9." : ""}`);
  for (const scene of plan.scenes) for (const id of fillerBands(scene, frame.width, frame.height)) warnings.push(`Escena «${scene.id}»: «${id}» es una franja de relleno al pie: sacala. Abajo sigue el mismo elemento de la escena o queda el fondo limpio.`);
  for (const scene of plan.scenes) for (const board of scene.layers.filter(isBoard)) warnings.push(...boardWarnings(scene, board, plan).map((problem) => `Escena «${scene.id}»: ${problem}`));
  const ids = new Set<string>();
  const size = STUDIO_SIZES[plan.format];
  const captureIds = new Set<string>();
  for (const capture of plan.captures) {
    if (captureIds.has(capture.id)) errors.push(`La captura «${capture.id}» está repetida.`);
    captureIds.add(capture.id);
    if (!plan.scenes.some((scene) => scene.layers.some((layer) => layerSources(layer).includes(`capture:${capture.id}`)))) warnings.push(`La captura «${capture.id}» no se muestra en ninguna escena.`);
    const banned = "demo" in capture.source ? forbiddenInDemo(capture.source.demo, request?.request ?? "") : [];
    if (banned.length > 0) warnings.push(`La captura «${capture.id}» muestra ${banned.map((word) => `${word}s`).join(" y ")}, el pedido lo prohíbe y los textos de una demo no se cambian: sacala y dibujá esa pantalla con formas y textos.`);
    if ("url" in capture.source && !request?.apps?.some((app) => sameOrigin(app.url, (capture.source as { url: string }).url))) errors.push(`La captura «${capture.id}» apunta a una dirección que el dueño no nombró en el pedido.`);
  }
  for (const scene of plan.scenes) {
    if (ids.has(scene.id)) errors.push(`La escena «${scene.id}» está repetida.`);
    ids.add(scene.id);
    const layerIds = new Set<string>();
    for (const layer of scene.layers) {
      if (layerIds.has(layer.id)) errors.push(`Escena «${scene.id}»: la capa «${layer.id}» está repetida.`);
      layerIds.add(layer.id);
      if ((layer.fromMs ?? 0) >= scene.durationMs) errors.push(`Escena «${scene.id}»: «${layer.id}» empieza después de que termina la escena.`);
      for (const source of layerSources(layer)) {
        if (!source.startsWith("capture:") && attachments && !attachments.has(source)) errors.push(`Escena «${scene.id}»: el archivo de «${layer.id}» no existe.`);
        if (source.startsWith("capture:") && !plan.captures.some((capture) => `capture:${capture.id}` === source)) errors.push(`Escena «${scene.id}»: «${layer.id}» muestra «${source}» y el plan no tiene esa captura.`);
      }
      if (layer.type === "device") {
        const zoom = highest(layer.zoom);
        if ((layer.device === "iphone" || layer.device === "android") && layer.screen && zoom > MAX_PHONE_ZOOM) warnings.push(`Escena «${scene.id}»: el zoom ${zoom} de «${layer.id}» recorta los costados de la pantalla: dejalo en 1 y agrandá w.`);
        if (!layer.screen) warnings.push(`Escena «${scene.id}»: el dispositivo «${layer.id}» no tiene pantalla (screen): se vería vacío.`);
        for (const note of layer.notifications) if (note.fromMs >= scene.durationMs) errors.push(`Escena «${scene.id}»: un aviso de «${layer.id}» empieza después de que termina la escena.`);
      }
      if (layer.type !== "text") continue;
      if (layer.size < 3.2) errors.push(`Escena «${scene.id}»: «${layer.text.slice(0, 24)}» es demasiado chico para leerlo en un celular (mínimo 3.2).`);
      const color = resolveColor(layer.color, plan.style.palette);
      const bg = behind(scene, layer, plan);
      if (bg && /^#[0-9a-f]{6}$/i.test(color) && /^#[0-9a-f]{6}$/i.test(bg) && contrastRatio(color, bg) < MIN_CONTRAST && !layer.outline) {
        warnings.push(`Escena «${scene.id}»: «${layer.text.slice(0, 24)}» tiene poco contraste con lo que tiene detrás.`);
      }
      const x = restingValue(layer.x) ?? 0.5;
      const y = restingValue(layer.y) ?? 0.5;
      if (layer.wrap && !layer.orbit && (x < 0.03 || x > 0.97 || y < 0.03 || y > 0.97)) warnings.push(`Escena «${scene.id}»: «${layer.text.slice(0, 24)}» queda pegado al borde.`);
      const longest = Math.max(...layer.text.split(/\s+/).map((word) => word.length));
      const wordPx = longest * layer.size * 0.58 * (1 + layer.tracking) * (Math.min(size.width, size.height) / 100);
      if (wordPx > size.width * layer.maxWidth * 1.02 && !layer.text.includes(" ")) errors.push(`Escena «${scene.id}»: «${layer.text.slice(0, 24)}» no entra en el ancho del cuadro; bajale el tamaño.`);
    }
    if (scene.product3d) {
      const last = scene.product3d.camera.at(-1);
      if (last && last.t > scene.durationMs + 1) warnings.push(`Escena «${scene.id}»: la cámara 3D termina después de la escena.`);
    }
    if (scene.narration) {
      const speech = (scene.narration.text.length / SPOKEN_CHARS_PER_SECOND) * 1000 + scene.narration.delayMs;
      if (plan.audio.voice === "none") warnings.push(`Escena «${scene.id}»: tiene narración pero la voz está apagada.`);
      else if (speech > scene.durationMs * 1.25) warnings.push(`Escena «${scene.id}»: la narración probablemente dura más que la escena y se va a extender.`);
    }
  }
  if (plan.captions.enabled && plan.audio.voice === "none") warnings.push("Subtítulos prendidos sin voz: no hay nada que subtitular.");
  const band: string[] = [];
  if (plan.captions.enabled && plan.audio.voice !== "none" && plan.captions.position !== "center") {
    for (const scene of plan.scenes) {
      if (!scene.narration || scene.captions === false) continue;
      const speech = scene.narration.delayMs + (scene.narration.text.length / SPOKEN_CHARS_PER_SECOND) * 1000;
      for (const id of bandConflicts(scene, size.width, size.height, { fromMs: scene.narration.delayMs, toMs: Math.min(scene.durationMs, speech) }, plan.captions.position)) {
        band.push(`Escena «${scene.id}»: «${id}» tapa la franja de los subtítulos (${madeForAds(plan) ? "y 0.16 a 0.24" : plan.format === "vertical" ? "y 0.72 a 0.83" : "y 0.82 a 0.92"} del cuadro)${reaches(scene, id, size)}: ${madeForAds(plan) ? "bajala para que empiece en y 0.26" : "subila, achicala"} o sacala de ahí mientras se habla.`);
      }
    }
  }
  warnings.push(...band);
  return { errors, warnings, band };
}

/** Stable JSON: object keys sorted, so the same scene always hashes the same. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export interface SceneKeyContext {
  plan: StudioPlan;
  words: { text: string; fromMs: number; toMs: number }[];
  assetDigests: Record<string, string>;
  engine: string;
}

function sceneAssets(scene: Scene, digests: Record<string, string>): Record<string, string> {
  const used = scene.layers.flatMap(layerSources);
  return Object.fromEntries(used.flatMap((id) => (digests[id] ? [[id, digests[id]!]] : [])));
}

/** The files a video may use: what the owner attached to this request, the brand's own and what the previous version already used. */
export function allowedAttachments(request: StudioRequest, brand: StudioBrand | undefined, parent: StudioPlan | undefined): Set<string> {
  const ids = new Set<string>(request.attachmentIds);
  if (brand?.logoAttachmentId) ids.add(brand.logoAttachmentId);
  for (const example of brand?.examples ?? []) if (example.attachmentId) ids.add(example.attachmentId);
  for (const scene of parent?.scenes ?? []) for (const layer of scene.layers) {
    for (const source of layerSources(layer)) if (!source.startsWith("capture:")) ids.add(source);
  }
  return ids;
}

const waitsForWords = (layer: Layer): boolean => isBoard(layer) && lostMoments(layer, []).length > 0;

/** Identity of a rendered scene: everything that changes a pixel of it, and nothing else. */
export function sceneKey(scene: Scene, context: SceneKeyContext): string {
  const { plan } = context;
  const size = STUDIO_SIZES[plan.format];
  const captions = scene.narration && plan.captions.enabled && scene.captions !== false ? plan.captions : null;
  return createHash("sha256")
    .update(canonical({ scene, size, fps: STUDIO_FPS, palette: plan.style.palette, fonts: plan.style.fonts, captions, words: captions || scene.layers.some(waitsForWords) ? context.words : [], assets: sceneAssets(scene, context.assetDigests), engine: context.engine }))
    .digest("hex")
    .slice(0, 24);
}

/** Puts the scenes the owner wanted untouched back exactly as they were. */
export function keepScenes(previous: StudioPlan, next: StudioPlan, keep: readonly string[]): StudioPlan {
  const wanted = new Set(keep);
  const old = new Map(previous.scenes.map((scene) => [scene.id, scene]));
  const used = new Set<string>();
  const scenes = next.scenes.map((scene) => {
    const before = old.get(scene.id);
    if (wanted.has(scene.id) && before) {
      used.add(scene.id);
      return before;
    }
    return scene;
  });
  for (const id of wanted) {
    const before = old.get(id);
    if (before && !used.has(id)) scenes.push(before);
  }
  return { ...next, scenes };
}
