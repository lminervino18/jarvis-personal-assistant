import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { boardParts, type BoardLayer, type BoardMove, type BoardNode, type BoardTrace } from "@jarvis/contracts";
import { AbsoluteFill, Img } from "remotion";
import { AUDIT_MARK, ms } from "./board-time.js";
import { ScreenView, fitScreen, type ScreenLayer } from "./screen.js";
import type { Stage } from "./layers.js";
import { ease, evalTrack, resolveColor } from "./track.js";

type Timed = Pick<BoardNode, "in" | "out" | "moves"> & { enter?: string | undefined };

/** Part of the frame the content may use, as fractions; what goes behind it ignores it and reaches the edges. */
export interface BoardArea {
  top: number;
  bottom: number;
  side: number;
}

/** Whether a board goes on to the foot of a vertical video: when it says so, or when it shows a phone, whose lower half may be covered. */
function reachesDown(board: Pick<BoardLayer, "reach" | "root">): boolean {
  return board.reach ? board.reach === "full" : boardParts(board).some((part) => part.k === "screen" && part.frame === "phone");
}

/**
 * The part of the frame where a board puts its content: clear of the captions and, in a vertical video,
 * of what the networks cover in an ad.
 */
export function boardArea(board: Pick<BoardLayer, "reach" | "root">, size: { width: number; height: number }, captions: "top" | "center" | "bottom" | undefined): BoardArea {
  if (size.height > size.width) {
    if (captions === "bottom") return { top: 0.08, bottom: 0.7, side: 0.08 };
    return { top: captions ? 0.26 : 0.15, bottom: reachesDown(board) ? 0.9 : 0.65, side: 0.1 };
  }
  return { top: captions === "top" ? 0.2 : 0.07, bottom: captions && captions !== "top" ? 0.79 : 0.93, side: 0.06 };
}

const FLEX = { start: "flex-start", center: "center", end: "flex-end", stretch: "stretch", between: "space-between", around: "space-evenly" } as const;
const ENTER_MS = 420;
const clamp = (x: number) => Math.min(1, Math.max(0, x));

const START = { x: 0, y: 0, scale: 1, rotate: 0, opacity: 1, draw: 1 };
type State = typeof START;

/** Where every property is at one instant: each step starts from where the previous one left it. */
export function stateAt(moves: readonly BoardMove[] | undefined, tMs: number): State {
  const state = { ...START };
  for (const move of [...(moves ?? [])].sort((a, b) => ms(a.at) - ms(b.at))) {
    if (tMs < ms(move.at)) {
      if (move.draw !== undefined && !(moves ?? []).some((other) => other !== move && ms(other.at) < ms(move.at) && other.draw !== undefined)) state.draw = 0;
      continue;
    }
    const p = ease(move.ease ?? "inout", clamp((tMs - ms(move.at)) / Math.max(1, move.ms ?? 500)));
    for (const key of Object.keys(START) as (keyof State)[]) {
      const target = move[key];
      if (target === undefined) continue;
      const from = key === "draw" && state.draw === 1 && target === 1 ? 0 : state[key];
      state[key] = from + (target - from) * p;
    }
  }
  return state;
}

function fillAt(fill: string | undefined, moves: readonly BoardMove[] | undefined, tMs: number, c: (token: string) => string): string | undefined {
  let value = fill ? c(fill) : undefined;
  for (const move of moves ?? []) {
    if (!move.fill || tMs < ms(move.at)) continue;
    const p = Math.round(clamp((tMs - ms(move.at)) / Math.max(1, move.ms ?? 500)) * 100);
    value = value && value !== "none" && value !== "transparent" ? `color-mix(in srgb, ${c(move.fill)} ${p}%, ${value})` : c(move.fill);
  }
  return value;
}

function entrance(node: Timed, tMs: number): { opacity: number; transform: string } {
  if (node.in === undefined) return { opacity: 1, transform: "" };
  const p = clamp((tMs - ms(node.in)) / ENTER_MS);
  const e = ease("expo", p);
  const opacity = p <= 0 ? 0 : Math.min(1, p * 3);
  switch (node.enter ?? "up") {
    case "none":
      return { opacity: p > 0 ? 1 : 0, transform: "" };
    case "fade":
      return { opacity: ease("out", p), transform: "" };
    case "up":
      return { opacity, transform: `translateY(${(1 - e) * 1.6}em)` };
    case "down":
      return { opacity, transform: `translateY(${(1 - e) * -1.6}em)` };
    case "left":
      return { opacity, transform: `translateX(${(1 - e) * -4}em)` };
    case "right":
      return { opacity, transform: `translateX(${(1 - e) * 4}em)` };
    case "pop":
      return { opacity, transform: `scale(${0.6 + 0.4 * ease("back", p)})` };
    default:
      return { opacity: p > 0 ? 1 : 0, transform: "" };
  }
}

function leaving(node: Timed, tMs: number): number {
  return node.out === undefined ? 1 : 1 - ease("out", clamp((tMs - ms(node.out)) / 260));
}

function Words({ node, tMs, c }: { node: Extract<BoardNode, { k: "text" }>; tMs: number; c: (token: string) => string }) {
  const mode = node.enter;
  const split = node.in !== undefined && (mode === "words" || mode === "letters" || mode === "type");
  const marked = (piece: string, key: string) => {
    const hit = /^\{(.+?)\}(.*)$/.exec(piece);
    return hit ? <span key={key}><span style={{ color: c(node.mark ?? "accent") }}>{hit[1]}</span>{hit[2]}</span> : piece;
  };
  let index = 0;
  const said = node.t.replace(/\{([^}]+)\}/g, (_, inner: string) => inner.split(" ").map((word) => `{${word}}`).join(" "));
  return (
    <>
      {said.split("\n").map((line, row) => (
        <div key={row}>
          {line.split(" ").map((word, i) => {
            if (!split) return <span key={i}>{marked(word, `${i}`)}{" "}</span>;
            const units = mode === "words" ? [word] : [...word.replace(/[{}]/g, "")];
            const accent = word.startsWith("{") ? { color: c(node.mark ?? "accent") } : {};
            return (
              <span key={i} style={{ display: "inline-block", whiteSpace: "pre", ...accent }}>
                {units.map((unit, j) => {
                  const p = clamp((tMs - ms(node.in) - index++ * (mode === "words" ? 90 : 32)) / (mode === "type" ? 1 : 380));
                  return <span key={j} style={{ display: "inline-block", opacity: Math.min(1, p * 2), transform: mode === "type" ? "none" : `translateY(${(1 - ease("expo", p)) * 0.5}em)` }}>{mode === "words" ? marked(unit, `${j}`) : unit}</span>;
                })}
                {" "}
              </span>
            );
          })}
        </div>
      ))}
    </>
  );
}

/** Where a label without an anchor hangs from: its middle, unless that takes it out of the drawing. */
function labelAnchor(item: Extract<BoardTrace, { k: "label" }>, width: number): "start" | "middle" | "end" {
  if (item.anchor) return item.anchor;
  const half = item.t.length * item.size * 0.28;
  if (item.x0 >= 0 && item.x0 - half < 0 && item.x0 < width / 2) return "start";
  if (item.x0 <= width && item.x0 + half > width && item.x0 > width / 2) return "end";
  return "middle";
}

function Drawn({ item, tMs, c, stage, width }: { item: BoardTrace; tMs: number; c: (token: string) => string; stage: Stage; width: number }): ReactNode {
  const s = stateAt(item.moves, tMs);
  const drawn = item.in !== undefined && item.enter === "draw" ? ease("inout", clamp((tMs - ms(item.in)) / 900)) : s.draw;
  const enter = item.in === undefined ? 1 : item.enter === "draw" || item.enter === "none" ? (tMs >= ms(item.in) ? 1 : 0) : ease("out", clamp((tMs - ms(item.in)) / 300));
  const opacity = s.opacity * (item.k === "repeat" ? 1 : enter) * leaving(item, tMs);
  if (opacity <= 0) return null;
  const pop = item.in !== undefined && item.enter === "pop" && item.k !== "repeat" ? 0.5 + 0.5 * ease("back", clamp((tMs - ms(item.in)) / ENTER_MS)) : 1;
  const style: CSSProperties = { transformBox: "fill-box", transformOrigin: "50% 50%", transform: `translate(${s.x}px, ${s.y}px) rotate(${s.rotate}deg) scale(${s.scale * pop})`, opacity };
  if (item.k === "repeat") {
    const cols = item.cols ?? item.n;
    return (
      <g style={style}>
        {Array.from({ length: item.n }, (_, i) => {
          const later = i * (item.stagger ?? 0);
          const copy = { ...item.item, ...(item.in !== undefined ? { in: ms(item.in) + later, enter: item.enter ?? "pop" } : {}) } as BoardTrace;
          return <g key={i} transform={`translate(${(i % cols) * (item.dx ?? 0)} ${Math.floor(i / cols) * (item.dy ?? 0)})`}><Drawn item={copy} tMs={tMs} c={c} stage={stage} width={width} /></g>;
        })}
      </g>
    );
  }
  if (item.k === "g") {
    const pivot: CSSProperties = item.pivot ? { transformBox: "view-box", transformOrigin: `${item.pivot[0]}px ${item.pivot[1]}px` } : {};
    return <g style={{ ...style, ...pivot }}>{item.items.map((child, i) => <Drawn key={i} item={child} tMs={tMs} c={c} stage={stage} width={width} />)}</g>;
  }
  const fill = fillAt("fill" in item ? item.fill : undefined, item.moves, tMs, c);
  if (item.k === "label") {
    return <text x={item.x0} y={item.y0} fontSize={item.size} textAnchor={labelAnchor(item, width)} fontWeight={item.weight ?? 600} fontFamily={`"${item.font === "display" ? stage.style.fonts.display : stage.style.fonts.body}"`} fill={fill ?? c("ink")} style={style}>{item.t}</text>;
  }
  const partial = drawn < 1;
  const paint = { fill: fill ?? "none", fillOpacity: partial ? Math.max(0, drawn * 2 - 1) : 1, stroke: item.stroke ? c(item.stroke) : "none", strokeWidth: item.width ?? 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, ...(partial ? { pathLength: 1, strokeDasharray: 1, strokeDashoffset: 1 - drawn } : "dash" in item && item.dash ? { strokeDasharray: item.dash } : {}), style };
  switch (item.k) {
    case "path":
      return <path d={item.d} {...paint} />;
    case "circle":
      return <circle cx={item.cx} cy={item.cy} r={item.r} {...paint} />;
    case "rect":
      return <rect x={item.x0} y={item.y0} width={item.w} height={item.h} rx={item.r ?? 0} {...paint} />;
    case "line":
      return <line x1={item.x1} y1={item.y1} x2={item.x2} y2={item.y2} {...paint} />;
  }
}

/** The narrowest a card or a sheet is drawn, as a part of the room: below this its texts are not read. */
const MIN_CARD = { tall: 0.8, wide: 0.42 };

function View({ node, tMs, stage, room, parent, full, main }: { node: BoardNode; tMs: number; stage: Stage; room: { width: number; height: number }; parent?: "col" | "row" | "grid" | "stack"; full?: boolean; main?: boolean }): ReactNode {
  const c = (token: string) => resolveColor(token as never, stage.style.palette);
  const s = stateAt(node.moves, tMs);
  const enter = entrance(node, tMs);
  const opacity = s.opacity * enter.opacity * leaving(node, tMs);
  const stretched = parent === "col" && node.h === undefined && Boolean(node.grow);
  const filling: CSSProperties = stretched || full ? { position: "absolute", inset: 0 } : {};
  const holds = node.k !== "draw" && node.k !== "image" && node.k !== "screen";
  const style: CSSProperties = {
    opacity,
    transform: `translate(${s.x}em, ${s.y}em) ${enter.transform} rotate(${s.rotate + (node.tilt ?? 0)}deg) scale(${s.scale})`,
    boxSizing: "border-box",
    minWidth: holds ? "min-content" : 0,
    minHeight: holds ? "min-content" : 0,
    ...(node.w !== undefined ? { width: `${node.w * 100}%` } : {}),
    ...(node.h !== undefined ? { height: `${node.h * 100}%` } : {}),
    ...(node.grow ? { flex: `${node.grow} 1 0` } : { flexShrink: 0 }),
    ...(node.self ? { alignSelf: FLEX[node.self] } : {}),
    ...(parent === "stack" ? { gridArea: "1 / 1" } : {}),
  };
  switch (node.k) {
    case "col":
    case "row":
    case "grid":
    case "stack": {
      const inner: CSSProperties = {
        ...style,
        gap: `${node.gap ?? 1}em`,
        padding: `${node.pad ?? 0}em`,
        ...(node.bg ? { background: fillAt(node.bg, node.moves, tMs, c) } : {}),
        ...(node.radius ? { borderRadius: `${node.radius}em` } : {}),
        ...(node.border ? { border: `0.14em solid ${c(node.border)}` } : {}),
      };
      if (node.k === "grid") Object.assign(inner, { display: "grid", gridTemplateColumns: `repeat(${node.cols ?? 2}, minmax(0, 1fr))`, alignItems: FLEX[node.align ?? "stretch"] });
      else if (node.k === "stack") Object.assign(inner, { display: "grid", gridTemplate: "minmax(0, 1fr) / minmax(0, 1fr)", placeItems: FLEX[node.align ?? "center"] });
      else Object.assign(inner, { display: "flex", flexDirection: node.k === "col" ? "column" : "row", alignItems: FLEX[node.align ?? "center"], justifyContent: FLEX[node.justify ?? "center"] });
      return <div style={inner}>{node.items.map((item, i) => <View key={i} node={item} tMs={tMs} stage={stage} room={room} parent={node.k} main={main && node.k === "col"} />)}</div>;
    }
    case "text": {
      const size = node.size ?? 1;
      const strike = node.strike === undefined ? 0 : ease("inout", clamp((tMs - ms(node.strike)) / 450));
      return (
        <div data-text={node.t} style={{ ...style, maxWidth: "100%", flexShrink: 1 }}>
          <div style={{ fontFamily: `"${node.font === "body" ? stage.style.fonts.body : stage.style.fonts.display}"`, fontSize: `${size}em`, fontWeight: node.weight ?? (node.font === "body" ? 500 : 650), color: c(node.color ?? "ink"), lineHeight: node.leading ?? (size > 1.6 ? 1.06 : 1.25), letterSpacing: `${node.tracking ?? 0}em`, textAlign: node.align ?? "center", textTransform: node.upper ? "uppercase" : "none", fontStyle: node.italic ? "italic" : "normal", textWrap: "balance", ...(strike > 0 ? { backgroundImage: `linear-gradient(${c("accent2")}, ${c("accent2")})`, backgroundSize: `${strike * 100}% 0.09em`, backgroundPosition: "0 56%", backgroundRepeat: "no-repeat" } : {}) }}>
            <Words node={node} tMs={tMs} c={c} />
          </div>
        </div>
      );
    }
    case "count": {
      const value = Math.round(node.from + (node.to - node.from) * ease("out", clamp((tMs - ms(node.at)) / Math.max(1, node.ms))));
      return <div data-text="count" style={{ ...style, fontFamily: `"${stage.style.fonts.display}"`, fontSize: `${node.size ?? 4}em`, fontWeight: 650, lineHeight: 1, fontVariantNumeric: "tabular-nums", color: c(node.color ?? "ink") }}>{node.before}{value}{node.after}</div>;
    }
    case "draw": {
      const [w, h] = node.box;
      return (
        <div data-seen="un dibujo" {...(main && node.grow ? { "data-main": "" } : {})} style={{ ...style, position: "relative", ...(node.w === undefined && node.h === undefined && !full ? { width: "100%" } : {}), ...(full ? { width: "100%", height: "100%" } : {}), ...(node.h === undefined && !node.grow && !full ? { aspectRatio: `${w} / ${h}` } : {}) }}>
          <svg width="100%" height="100%" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio={full ? "xMidYMid slice" : "xMidYMid meet"} style={{ ...filling, display: "block", overflow: "visible" }}>
            {node.items.map((item, i) => <Drawn key={i} item={item} tMs={tMs} c={c} stage={stage} width={w} />)}
          </svg>
        </div>
      );
    }
    case "image": {
      const asset = stage.assets[node.attachmentId];
      if (!asset) return null;
      const free = node.w === undefined && node.h === undefined && !node.grow;
      const [x, y] = node.focus ?? [0.5, 0.5];
      return (
        <div data-image="" data-seen="una imagen" {...(main && node.grow ? { "data-main": "" } : {})} style={{ ...style, ...(full || free ? { width: "100%" } : {}), ...(full ? { height: "100%" } : free ? { flex: "1 1 0" } : {}), position: "relative", borderRadius: `${node.radius ?? 0}em`, overflow: "hidden" }}>
          <Img src={`${stage.assetBase}/${asset.file}`} style={{ ...filling, width: "100%", height: "100%", display: "block", objectFit: node.fit ?? "cover", objectPosition: `${x * 100}% ${y * 100}%` }} />
          {node.shade ? <div style={{ position: "absolute", inset: 0, background: `rgba(0,0,0,${node.shade})` }} /> : null}
        </div>
      );
    }
    case "screen": {
      const wide = stage.width > stage.height;
      const px = node.frame === "phone" ? Math.min((node.w ?? 0.8) * stage.vmin * 0.9, room.height * (wide ? 0.75 : stage.height > stage.width ? 0.62 : 0.85)) : Math.max(node.w ?? 0, wide ? MIN_CARD.wide : MIN_CARD.tall) * room.width;
      const layer = { id: "screen", type: "screen", frame: node.frame, tone: node.tone ?? "light", header: node.header, blocks: node.blocks.map(({ in: from, on, ...block }) => ({ ...block, ...(from !== undefined ? { fromMs: ms(from) } : {}), ...(on !== undefined ? { onMs: ms(on) } : {}) })), w: (px / stage.vmin) * 100, maxH: Math.min(node.h ?? 1, 1) * (room.height / stage.height) } as ScreenLayer;
      const bezel = layer.frame === "phone" ? px * 0.056 : 0;
      const fitted = fitScreen(layer, px - bezel, layer.maxH * stage.height - bezel);
      const tall = fitted.height + bezel;
      const shrunk = (size: number) => `calc(${size}px * var(--shrink, 1))`;
      return (
        <div data-screen={fitted.unit} style={{ ...style, width: shrunk(px), height: shrunk(tall), position: "relative", margin: "0 auto" }}>
          <div style={{ width: px, height: tall, transform: "scale(var(--shrink, 1))", transformOrigin: "0 0" }}>
            <ScreenView layer={{ ...layer, x: px / 2 / stage.width, y: tall / 2 / stage.height }} stage={stage} tMs={tMs} />
          </div>
        </div>
      );
    }
  }
}

/** How far the tail of a letter hangs under its line without being cut, in units. */
const LETTER_TAIL = 0.4;

/** The part of the height a picture or a drawing keeps when it shares a column with words. */
const MIN_MAIN = 0.5;

/** Whether an element paints over what is behind it. A line does not: it crosses a text out or underlines it. */
function paints(el: Element): boolean {
  const style = getComputedStyle(el);
  if (Number(style.opacity) <= 0.5 || el.tagName === "svg" || el.tagName === "line") return false;
  if (el instanceof SVGElement) return style.fill !== "none";
  return el.tagName === "IMG" || style.backgroundImage !== "none" || !/^(transparent|rgba\(.*, 0\))$/.test(style.backgroundColor);
}

/** Whether something drawn in front hides part of a text, looking at a few points over it. */
function isCovered(el: Element, box: DOMRect): boolean {
  const points = [0.1, 0.3, 0.5, 0.7, 0.9].flatMap((x) => [0.3, 0.7].map((y) => document.elementsFromPoint(box.left + box.width * x, box.top + box.height * y)));
  const inFront = (stack: Element[]) => stack.slice(0, Math.max(0, stack.findIndex((item) => item === el || el.contains(item) || item.contains(el))));
  return points.filter((stack) => inFront(stack).some((item) => !item.closest("[data-captions]") && paints(item))).length >= 2;
}

/** Under this part of a vertical video the networks put their own buttons. */
const LOWEST_TEXT = 0.67;

/** Faults of a frame as it was really drawn: text cut, covered, too small to read, or nothing to look at. */
export function auditFrame(root: HTMLElement, width: number, height: number, lowest = 1): string[] {
  const stageBox = root.parentElement!.getBoundingClientRect();
  const k = stageBox.width / width || 1;
  const faults: string[] = [];
  const seen: { text: string; box: DOMRect; el: Element }[] = [];
  for (const el of root.querySelectorAll<HTMLElement>("[data-text], svg text")) {
    let opacity = 1;
    for (let at: Element | null = el; at && at !== root.parentElement; at = at.parentElement) opacity *= Number(getComputedStyle(at).opacity);
    if (opacity < 0.5) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    const box = range.getBoundingClientRect();
    if (box.width === 0) continue;
    const text = (el.textContent ?? "").trim().slice(0, 40);
    const name = `«${text}»`;
    if (box.left < stageBox.left - 2 || box.top < stageBox.top - 2 || box.right > stageBox.right + 2 || box.bottom > stageBox.top + height * k + 2) faults.push(`${name} se sale del cuadro`);
    else if (el instanceof HTMLElement && box.bottom > stageBox.top + height * k * lowest) faults.push(`${name} queda muy abajo: lo tapan los botones de la red; subilo o sacá "reach"`);
    const size = el instanceof SVGElement ? el.getBoundingClientRect().height * 0.8 : parseFloat(getComputedStyle(el.firstElementChild ?? el).fontSize) * k;
    if (size / k < 30) faults.push(`${name} mide ${Math.round(size / k)} px: no se lee en un celular (mínimo 30)`);
    for (const other of seen) {
      const w = Math.min(box.right, other.box.right) - Math.max(box.left, other.box.left);
      const h = Math.min(box.bottom, other.box.bottom) - Math.max(box.top, other.box.top);
      if (w > 4 * k && h > 0.3 * Math.min(box.height, other.box.height)) faults.push(`${name} y «${other.text}» se pisan`);
    }
    seen.push({ text, box, el });
    if (isCovered(el, box)) faults.push(`${name} queda tapado en parte por algo que tiene adelante: cambiá el orden o separalos`);
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-content] [data-seen]")) {
    if (Math.min(el.offsetWidth, el.offsetHeight) < 24) faults.push(`${el.dataset.seen} quedó sin lugar y no se ve: dale "w", "h" o "grow"`);
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-screen]")) {
    const letters = (Number(el.dataset.screen) * el.getBoundingClientRect().width) / Math.max(1, el.offsetWidth * k);
    const shown = letters * Number(getComputedStyle(el).getPropertyValue("--shrink") || 1);
    if (shown < 24) faults.push(`lo que importa de la pantalla se lee chico (letras de ${Math.round(shown)} px): dale más lugar, menos bloques o un marco "card" más ancho`);
  }
  const content = [...root.querySelectorAll("[data-content] [data-text], [data-content] svg *, [data-content] [data-image], [data-content] [data-screen]")].filter((el) => el.tagName !== "g" && el.getBoundingClientRect().width > 0 && Number(getComputedStyle(el).opacity) > 0.3).map((el) => el.getBoundingClientRect());
  if (content.length > 0 && !root.hasAttribute("data-backed")) {
    const wide = (Math.max(...content.map((box) => box.right)) - Math.min(...content.map((box) => box.left))) / (width * k);
    const tall = (Math.max(...content.map((box) => box.bottom)) - Math.min(...content.map((box) => box.top))) / (height * k);
    if (wide < 0.55 && tall < 0.4) faults.push(`lo que importa ocupa solo el ${Math.round(wide * 100)} % del ancho: agrandalo, igual en todas las escenas que repiten el dibujo`);
  }
  return faults;
}

/**
 * A scene made of boxes that arrange themselves, whatever they hold: words, drawings, pictures or screens.
 * Every size hangs from one unit, which shrinks until the content really fits its area.
 */
export function BoardView({ board, area, stage, tMs, audit }: { board: BoardLayer; area: BoardArea; stage: Stage; tMs: number; audit?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const cam = stateAt(board.camera, tMs);
  const base = stage.vmin * 0.05;
  const room = { width: (1 - area.side * 2) * stage.width, height: (area.bottom - area.top) * stage.height };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let unit = base;
    const tight = () => el.scrollHeight > el.clientHeight + unit * LETTER_TAIL || el.scrollWidth > el.clientWidth + 2;
    const main = board.root.k === "col" ? [...el.querySelectorAll<HTMLElement>("[data-main]")] : [];
    const squashed = () => unit > base * 0.6 && main.some((item) => item.clientHeight < el.clientHeight * MIN_MAIN);
    el.dataset.measuring = "";
    const resize = () => {
      el.style.fontSize = `${unit}px`;
      el.style.setProperty("--shrink", String(unit / base));
    };
    resize();
    while ((tight() && unit > base * 0.45) || squashed()) {
      unit *= 0.95;
      resize();
    }
    const short = tight();
    delete el.dataset.measuring;
    if (!audit) return;
    const faults = auditFrame(el.closest("[data-board]")!, stage.width, stage.height, stage.height > stage.width && reachesDown(board) ? LOWEST_TEXT : 1);
    if (short) faults.push("el contenido no entra en su lugar ni achicándolo: sacá algo o acortalo");
    if (faults.length > 0) console.warn(`${AUDIT_MARK}${JSON.stringify(faults)}`);
  });
  const whole: CSSProperties = { position: "absolute", left: 0, top: 0, width: stage.width, height: stage.height };
  const moved = `translate(${(evalTrack(board.x, tMs, 0.5) - 0.5 + cam.x) * 100}%, ${(evalTrack(board.y, tMs, 0.5) - 0.5 + cam.y) * 100}%) rotate(${evalTrack(board.rotate, tMs, 0) + cam.rotate}deg) scale(${evalTrack(board.scale, tMs, 1) * cam.scale})`;
  return (
    <div style={whole}>
      <div data-board="" {...(board.back ? { "data-backed": "" } : {})} style={{ ...whole, transform: moved, opacity: evalTrack(board.opacity, tMs, 1), fontSize: base }}>
        <style>{"[data-measuring] *{transform:none!important}[data-measuring] svg,[data-measuring] [data-screen]{overflow:hidden!important}"}</style>
        {board.back ? <AbsoluteFill><View node={board.back} tMs={tMs} stage={stage} room={stage} full /></AbsoluteFill> : null}
        <div ref={ref} data-content="" style={{ position: "absolute", left: area.side * stage.width, top: area.top * stage.height, ...room, display: "grid", gridTemplate: "minmax(0, 1fr) / minmax(0, 1fr)" }}>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "stretch", justifyContent: "center", minWidth: 0, minHeight: 0 }}><View node={{ ...board.root, grow: 1 }} tMs={tMs} stage={stage} room={room} parent="col" main /></div>
        </div>
      </div>
    </div>
  );
}
