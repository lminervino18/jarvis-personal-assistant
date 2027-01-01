import type { Layer, StudioStyle } from "@jarvis/contracts";
import type { CSSProperties, ReactNode } from "react";
import { Img, OffthreadVideo } from "remotion";
import { ease, evalTrack, resolveColor } from "./track.js";
import type { SceneAsset } from "./types.js";

export interface Stage {
  width: number;
  height: number;
  vmin: number;
  style: StudioStyle;
  assetBase: string;
  assets: Record<string, SceneAsset>;
  fps: number;
}

type TextLayer = Extract<Layer, { type: "text" }>;
type ShapeLayer = Extract<Layer, { type: "shape" }>;
type PathLayer = Extract<Layer, { type: "path" }>;

export const px = (stage: Stage, percent: number) => (percent * stage.vmin) / 100;

/** Position, size, rotation and opacity every layer shares, resolved at one instant. */
export function frame(stage: Stage, layer: Layer, tMs: number) {
  const orbit = layer.orbit;
  const angle = orbit ? ((orbit.fromDeg + (orbit.toDeg - orbit.fromDeg) * ease(orbit.ease, (tMs - orbit.startMs) / Math.max(1, orbit.endMs - orbit.startMs))) * Math.PI) / 180 : 0;
  const radius = orbit ? (orbit.r * stage.vmin) / 100 : 0;
  return {
    x: orbit ? orbit.cx * stage.width + Math.cos(angle) * radius : evalTrack(layer.x, tMs, 0.5) * stage.width,
    y: orbit ? orbit.cy * stage.height + Math.sin(angle) * radius * orbit.squash : evalTrack(layer.y, tMs, 0.5) * stage.height,
    scale: evalTrack(layer.scale, tMs, 1),
    rotate: evalTrack(layer.rotate, tMs, 0),
    opacity: evalTrack(layer.opacity, tMs, 1),
  };
}

export function boxStyle(f: ReturnType<typeof frame>): CSSProperties {
  return { position: "absolute", left: f.x, top: f.y, transform: `translate(-50%, -50%) rotate(${f.rotate}deg) scale(${f.scale})`, opacity: f.opacity, transformOrigin: "50% 50%" };
}

function revealUnit(layer: TextLayer, index: number, tMs: number): { opacity: number; transform: string; filter?: string } {
  const start = (layer.fromMs ?? 0) + index * layer.staggerMs;
  const p = Math.min(1, Math.max(0, (tMs - start) / Math.max(1, layer.revealMs)));
  switch (layer.reveal) {
    case "none":
      return { opacity: 1, transform: "none" };
    case "fade":
      return { opacity: ease("out", p), transform: "none" };
    case "chars-rise":
    case "words-rise":
      return { opacity: ease("out", Math.min(1, p * 1.6)), transform: `translateY(${(1 - ease("expo", p)) * 0.55}em)` };
    case "typewriter":
      return { opacity: p > 0 ? 1 : 0, transform: "none" };
    case "pop": {
      const s = 0.55 + 0.45 * ease("back", p);
      return { opacity: ease("out", Math.min(1, p * 2)), transform: `scale(${s})` };
    }
    case "slide-left":
      return { opacity: ease("out", Math.min(1, p * 1.4)), transform: `translateX(${(1 - ease("expo", p)) * -1.4}em)` };
    case "slide-right":
      return { opacity: ease("out", Math.min(1, p * 1.4)), transform: `translateX(${(1 - ease("expo", p)) * 1.4}em)` };
    case "blur-in":
      return { opacity: ease("out", p), transform: "none", filter: `blur(${(1 - p) * 0.35}em)` };
  }
}

/** Joins the pieces between spaces, so a line never breaks inside a word that is drawn letter by letter. */
export function wordRuns(spaces: readonly boolean[]): { from: number; to: number }[] {
  const runs: { from: number; to: number }[] = [];
  spaces.forEach((space, i) => {
    const last = runs.at(-1);
    if (!space && last && last.to === i && !spaces[i - 1]) last.to = i + 1;
    else runs.push({ from: i, to: i + 1 });
  });
  return runs;
}

interface Glyph {
  ch: string;
  hl: boolean;
}

/** Characters of a text with the ones between braces marked, so a word can carry one colored letter. */
function glyphs(text: string): Glyph[] {
  const out: Glyph[] = [];
  let hl = false;
  for (const ch of text) {
    if (ch === "{") hl = true;
    else if (ch === "}") hl = false;
    else out.push({ ch, hl });
  }
  return out;
}

export function TextView({ layer, stage, tMs }: { layer: TextLayer; stage: Stage; tMs: number }) {
  const f = frame(stage, layer, tMs);
  const { palette } = stage.style;
  const color = resolveColor(layer.color, palette);
  const highlight = resolveColor(layer.highlight, palette);
  const family = `"${layer.font === "display" ? stage.style.fonts.display : stage.style.fonts.body}", sans-serif`;
  const all = glyphs(layer.uppercase ? layer.text.toUpperCase() : layer.text);
  const perChar = layer.reveal === "chars-rise" || layer.reveal === "typewriter" || layer.reveal === "pop" || layer.reveal === "blur-in";
  const groups: Glyph[][] = [];
  if (perChar) for (const glyph of all) groups.push([glyph]);
  else {
    let word: Glyph[] = [];
    for (const glyph of all) {
      if (/\s/.test(glyph.ch)) {
        if (word.length) groups.push(word);
        groups.push([glyph]);
        word = [];
      } else word.push(glyph);
    }
    if (word.length) groups.push(word);
  }
  let index = 0;
  const drawn = groups.map((group, i) => {
    const content = group.map((glyph, k) => (glyph.hl ? <span key={k} style={{ color: highlight }}>{glyph.ch}</span> : glyph.ch));
    if (group.length === 1 && /\s/.test(group[0]!.ch)) return <span key={i}>{group[0]!.ch}</span>;
    const motion = revealUnit(layer, index++, tMs);
    return (
      <span key={i} style={{ display: "inline-block", whiteSpace: "pre", opacity: motion.opacity, transform: motion.transform, ...(motion.filter ? { filter: motion.filter } : {}) }}>
        {content}
      </span>
    );
  });
  const nodes: ReactNode[] = [];
  for (const { from, to } of wordRuns(groups.map((group) => group.length === 1 && /\s/.test(group[0]!.ch)))) {
    nodes.push(to - from > 1 ? <span key={`w${from}`} style={{ whiteSpace: "nowrap" }}>{drawn.slice(from, to)}</span> : drawn[from]);
  }
  const size = px(stage, layer.size);
  return (
    <div
      style={{
        ...boxStyle(f),
        ...(layer.wrap ? { whiteSpace: "pre-line", textWrap: "balance", width: layer.maxWidth * stage.width } : { whiteSpace: "pre", width: "max-content" }),
        textAlign: layer.align,
        fontFamily: family,
        fontWeight: layer.weight,
        fontSize: size,
        lineHeight: 1.08,
        letterSpacing: `${layer.tracking}em`,
        color,
        ...(layer.shadow ? { textShadow: `0 ${size * 0.06}px ${size * 0.28}px rgba(0,0,0,0.55)` } : {}),
        ...(layer.outline ? { WebkitTextStroke: `${Math.max(3, size * 0.075)}px ${resolveColor(layer.outline, palette)}`, paintOrder: "stroke fill" } : {}),
      }}
    >
      {nodes}
    </div>
  );
}

function shapeBody(layer: ShapeLayer, stage: Stage, tMs: number, w: number, h: number, id: string): ReactNode {
  const { palette } = stage.style;
  const fill = resolveColor(layer.fill, palette);
  const fill2 = layer.fill2 ? resolveColor(layer.fill2, palette) : undefined;
  const stroke = layer.stroke ? resolveColor(layer.stroke, palette) : undefined;
  const sw = (layer.strokeWidth * stage.vmin) / 1000;
  const progress = Math.min(1, Math.max(0, evalTrack(layer.progress, tMs, 1)));
  const paint = fill2 ? `url(#g-${id})` : fill;
  const defs = fill2 ? (
    <defs>
      {layer.gradient === "radial" ? (
        <radialGradient id={`g-${id}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={fill} />
          <stop offset="100%" stopColor={fill2} />
        </radialGradient>
      ) : (
        <linearGradient id={`g-${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={fill} />
          <stop offset="100%" stopColor={fill2} />
        </linearGradient>
      )}
    </defs>
  ) : null;
  const common = { fill: paint, stroke: stroke ?? "none", strokeWidth: sw };
  const r = px(stage, layer.radius);
  switch (layer.shape) {
    case "rect":
      return (
        <>
          {defs}
          <rect x={sw / 2} y={sw / 2} width={Math.max(0, w - sw)} height={Math.max(0, h - sw)} rx={r} {...common} />
        </>
      );
    case "circle":
      return (
        <>
          {defs}
          <ellipse cx={w / 2} cy={h / 2} rx={Math.max(0, (w - sw) / 2)} ry={Math.max(0, (h - sw) / 2)} {...common} />
        </>
      );
    case "ring": {
      const radius = Math.max(0, (Math.min(w, h) - Math.max(sw, 1)) / 2);
      const circumference = 2 * Math.PI * radius;
      return <circle cx={w / 2} cy={h / 2} r={radius} fill="none" stroke={stroke ?? paint} strokeWidth={Math.max(sw, 1)} strokeLinecap="round" strokeDasharray={`${circumference * progress} ${circumference}`} transform={`rotate(-90 ${w / 2} ${h / 2})`} />;
    }
    case "line": {
      const thick = Math.max(h, 1);
      return <line x1={thick / 2} y1={h / 2} x2={thick / 2 + (w - thick) * progress} y2={h / 2} stroke={stroke ?? paint} strokeWidth={thick} strokeLinecap="round" />;
    }
    case "plus": {
      const thick = Math.max(w * 0.28, 2);
      const rr = Math.min(r || thick * 0.3, thick / 2);
      return (
        <>
          {defs}
          <rect x={(w - thick) / 2} y={0} width={thick} height={h} rx={rr} fill={paint} stroke={common.stroke} strokeWidth={sw} />
          <rect x={0} y={(h - thick) / 2} width={w} height={thick} rx={rr} fill={paint} stroke={common.stroke} strokeWidth={sw} />
        </>
      );
    }
    case "arrow": {
      const thick = Math.max(h * 0.18, 2);
      const head = Math.min(h, w * 0.4);
      const length = (w - head * 0.6) * progress;
      return (
        <g fill={stroke ?? paint} stroke={stroke ?? paint}>
          <line x1={0} y1={h / 2} x2={length} y2={h / 2} strokeWidth={thick} strokeLinecap="round" />
          {progress > 0.92 ? <polygon points={`${w},${h / 2} ${w - head},${h / 2 - head / 2} ${w - head},${h / 2 + head / 2}`} stroke="none" /> : null}
        </g>
      );
    }
    case "star": {
      const points = Array.from({ length: 10 }, (_, i) => {
        const angle = (Math.PI / 5) * i - Math.PI / 2;
        const radius = i % 2 === 0 ? 1 : 0.42;
        return `${w / 2 + (Math.cos(angle) * radius * w) / 2},${h / 2 + (Math.sin(angle) * radius * h) / 2}`;
      }).join(" ");
      return (
        <>
          {defs}
          <polygon points={points} {...common} strokeLinejoin="round" />
        </>
      );
    }
    case "triangle":
      return (
        <>
          {defs}
          <polygon points={`${w / 2},${sw} ${w - sw},${h - sw} ${sw},${h - sw}`} {...common} strokeLinejoin="round" />
        </>
      );
    case "polygon": {
      const pts = layer.points ?? [[-1, -1], [1, -1], [0, 1]];
      return (
        <>
          {defs}
          <polygon points={pts.map(([x, y]) => `${((x + 1) / 2) * w},${((y + 1) / 2) * h}`).join(" ")} {...common} strokeLinejoin="round" />
        </>
      );
    }
  }
}

export function ShapeView({ layer, stage, tMs }: { layer: ShapeLayer; stage: Stage; tMs: number }) {
  const f = frame(stage, layer, tMs);
  const w = Math.max(1, px(stage, evalTrack(layer.w, tMs, 10)));
  const h = Math.max(1, px(stage, evalTrack(layer.h, tMs, evalTrack(layer.w, tMs, 10))));
  const glow = layer.glow > 0 ? `drop-shadow(0 0 ${layer.glow}px ${resolveColor(layer.stroke ?? layer.fill, stage.style.palette)})` : "";
  const blur = layer.blur > 0 ? `blur(${layer.blur}px)` : "";
  const filter = [glow, blur].filter(Boolean).join(" ");
  const pad = Math.max(layer.strokeWidth, 2);
  return (
    <div style={{ ...boxStyle(f), width: w, height: h, ...(filter ? { filter } : {}) }}>
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ overflow: "visible", display: "block" }} data-pad={pad}>
        {shapeBody(layer, stage, tMs, w, h, layer.id)}
      </svg>
    </div>
  );
}

export function PathView({ layer, stage, tMs }: { layer: PathLayer; stage: Stage; tMs: number }) {
  const f = frame(stage, layer, tMs);
  const size = px(stage, layer.size);
  const progress = Math.min(1, Math.max(0, evalTrack(layer.progress, tMs, 1)));
  const stroke = resolveColor(layer.stroke, stage.style.palette);
  return (
    <div style={{ ...boxStyle(f), width: size, height: size, ...(layer.glow > 0 ? { filter: `drop-shadow(0 0 ${layer.glow}px ${stroke})` } : {}) }}>
      <svg width={size} height={size} viewBox="0 0 100 100" style={{ overflow: "visible", display: "block" }}>
        <path d={layer.d} pathLength={1} fill={resolveColor(layer.fill, stage.style.palette)} stroke={stroke} strokeWidth={layer.strokeWidth} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={`${progress} 1.001`} />
      </svg>
    </div>
  );
}

export function MediaView({ layer, stage, tMs }: { layer: Extract<Layer, { type: "image" | "clip" }>; stage: Stage; tMs: number }) {
  const asset = stage.assets[layer.attachmentId];
  if (!asset) return null;
  const f = frame(stage, layer, tMs);
  const w = px(stage, layer.w);
  const h = layer.h !== undefined ? px(stage, layer.h) : undefined;
  const src = `${stage.assetBase}/${asset.file}`;
  const style: CSSProperties = { width: "100%", height: "100%", objectFit: layer.fit };
  return (
    <div style={{ ...boxStyle(f), width: w, ...(h !== undefined ? { height: h } : {}), borderRadius: px(stage, layer.radius), overflow: "hidden" }}>
      {layer.type === "clip" || asset.kind === "video" ? (
        <OffthreadVideo src={src} muted startFrom={Math.round((((layer.type === "clip" ? layer.startFromMs : 0) + (layer.fromMs ?? 0) * 0) / 1000) * stage.fps)} style={style} />
      ) : (
        <Img src={src} style={style} />
      )}
    </div>
  );
}
