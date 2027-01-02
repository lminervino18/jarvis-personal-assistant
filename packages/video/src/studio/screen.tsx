import type { CSSProperties, ReactNode } from "react";
import { boxStyle, frame, type Stage } from "./layers.js";
import { contrastRatio, ease, resolveColor } from "./track.js";

type Common = { fromMs?: number; onMs?: number };

export type ScreenBlock = Common &
  (
    | { kind: "title"; text: string }
    | { kind: "text"; text: string }
    | { kind: "row"; label: string; detail?: string; value?: string }
    | { kind: "chips"; options: string[]; picked?: string[] }
    | { kind: "button"; text: string }
    | { kind: "message"; text: string; mine?: boolean; from?: string }
    | { kind: "table"; cells: string[]; head?: boolean }
    | { kind: "week"; slots: { day: string; time: string; label: string; fresh?: boolean }[] }
    | { kind: "notice"; title: string; detail?: string }
    | { kind: "done"; text: string }
  );

export type ScreenLayer = {
  id: string;
  type: "screen";
  frame: "phone" | "card" | "paper";
  w: number;
  maxH: number;
  header?: string;
  tone: "light" | "dark";
  blocks: ScreenBlock[];
  fromMs?: number;
  toMs?: number;
  x?: number;
  y?: number;
  opacity?: number;
};

const DAYS = ["Lun", "Mar", "Mié", "Jue", "Vie"];
const CHAR = 0.54;

function linesOf(text: string, size: number, room: number): number {
  return Math.max(1, Math.ceil((text.length * size * CHAR) / room));
}

/** Height of a block in units of body text, for a screen `room` units wide. */
function unitsOf(block: ScreenBlock, room: number): number {
  switch (block.kind) {
    case "title":
      return linesOf(block.text, 1.55, room) * 1.55 * 1.15;
    case "text":
      return linesOf(block.text, 1, room) * 1.3;
    case "row":
      return block.detail ? 3.5 : 2.6;
    case "chips":
      return chipRows(block.options, room) * 2.5 - 0.4;
    case "button":
      return 2.8;
    case "message":
      return linesOf(block.text, 1, room * 0.68) * 1.3 + 1.2 + (block.from ? 1 : 0);
    case "table":
      return 2.4;
    case "week":
      return 2 + new Set(block.slots.map((slot) => slot.time)).size * 2.5;
    case "notice":
      return block.detail ? 4 : 2.8;
    case "done":
      return 7.5;
  }
}

function chipRows(options: string[], room: number): number {
  let rows = 1;
  let used = 0;
  for (const option of options) {
    const width = option.length * CHAR + 2;
    if (used > 0 && used + width > room) {
      rows++;
      used = 0;
    }
    used += width + 0.5;
  }
  return rows;
}

/** Width of each column of a table in units of body text, from its longest cell. */
function columnsOf(blocks: ScreenBlock[]): number[] {
  const columns: number[] = [];
  for (const block of blocks) if (block.kind === "table") block.cells.forEach((cell, i) => (columns[i] = Math.max(columns[i] ?? 0, cell.length * CHAR + 0.9)));
  return columns;
}

/** The narrowest a screen can be, in units of body text, before one of its lines gets cut. */
function roomNeeded(blocks: ScreenBlock[]): number {
  const table = columnsOf(blocks).reduce((sum, column) => sum + column, 0);
  return Math.max(0, table > 0 ? table + 2.6 : 0, ...blocks.map((block) => {
    if (block.kind === "row") return Math.max(block.label.length * CHAR * 1.1, (block.detail?.length ?? 0) * CHAR * 0.85) + (block.value ? block.value.length * CHAR + 0.7 : 0) + (block.onMs !== undefined ? 2.2 : 0) + 2;
    if (block.kind === "chips") return Math.max(...block.options.map((option) => option.length * CHAR + 2));
    if (block.kind === "button") return block.text.length * CHAR * 1.2 + 2;
    if (block.kind === "notice") return Math.max(block.title.length * 1.1, (block.detail?.length ?? 0) * 0.9) * CHAR + 4.8;
    if (block.kind === "week") return 3 + 5 * (Math.max(...block.slots.map((slot) => slot.label.length)) * CHAR * 0.9 + 0.9);
    return 0;
  }));
}

const GAP = 0.85;
const UNIT_MAX = 0.068;

/**
 * The size of the letters and the height of a screen, from what it shows: the letters grow until the
 * content fills the screen, and a screen with little to show is shorter instead of half empty.
 */
export function fitScreen(layer: ScreenLayer, width: number, maxHeight: number): { unit: number; height: number } {
  const total = (unit: number) => {
    const room = (width * 0.84) / unit;
    const header = layer.header ? 2.6 : 0;
    return (header + layer.blocks.reduce((sum, block) => sum + unitsOf(block, room) + GAP, 0) + 2.4) * unit;
  };
  let unit = width * UNIT_MAX;
  const need = roomNeeded(layer.blocks);
  while ((total(unit) > maxHeight || need * unit > width * 0.84) && unit > width * 0.03) unit *= 0.97;
  return { unit, height: Math.min(maxHeight, total(unit)) };
}

function Check({ size, color, p }: { size: number; color: string; p: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ flexShrink: 0 }}>
      <path d="M4.5 12.5l5 5L19.5 7" fill="none" stroke={color} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - p} />
    </svg>
  );
}

/** A phone, a card or a sheet whose content lays itself out: no block can cover another or fall outside. */
export function ScreenView({ layer, stage, tMs }: { layer: ScreenLayer; stage: Stage; tMs: number }) {
  const { palette, fonts } = stage.style;
  const c = (token: string) => resolveColor(token as never, palette);
  const dark = layer.tone === "dark";
  const surface = dark ? "#2B2B2B" : "#FFFDF8";
  const ink = dark ? "#F7F2EA" : "#2B2B2B";
  const width = (layer.w * stage.vmin) / 100;
  const bezel = layer.frame === "phone" ? width * 0.028 : 0;
  const { unit: u, height } = fitScreen(layer, width - bezel * 2, layer.maxH * stage.height - bezel * 2);
  const f = frame(stage, layer as never, tMs);
  const since = (at: number | undefined, ms: number) => (at === undefined ? 0 : Math.min(1, Math.max(0, (tMs - at) / ms)));
  const soft = `color-mix(in srgb, ${c("accent2")} 13%, ${surface})`;
  const line = `color-mix(in srgb, ${ink} 14%, transparent)`;
  const readable = (token: string) => contrastRatio(c(token), "#ffffff") >= 3.2;
  const strong = ["accent2", "accent", "ink"].map((token) => (readable(token) ? c(token) : undefined)).find(Boolean) ?? "#2B2B2B";
  const spark = c("accent") === strong ? c("accent2") : c("accent");
  const columns = columnsOf(layer.blocks);

  const view = (block: ScreenBlock): ReactNode => {
    const on = ease("out", since(block.onMs, 260));
    const mix = (from: string, to: string) => `color-mix(in srgb, ${to} ${Math.round(on * 100)}%, ${from})`;
    switch (block.kind) {
      case "title":
        return <div style={{ fontFamily: `"${fonts.display}"`, fontWeight: 600, fontSize: u * 1.55, lineHeight: 1.15, textWrap: "balance" }}>{block.text}</div>;
      case "text":
        return <div style={{ fontSize: u, lineHeight: 1.3, opacity: 0.72, textWrap: "balance" }}>{block.text}</div>;
      case "row":
        return (
          <div style={{ display: "flex", alignItems: "center", gap: u * 0.7, height: u * (block.detail ? 3.5 : 2.6), padding: `0 ${u * 0.9}px`, borderRadius: u * 0.8, background: mix(soft, `color-mix(in srgb, ${spark} 26%, ${surface})`) }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: u * 1.05, whiteSpace: "nowrap" }}>{block.label}</div>
              {block.detail ? <div style={{ fontSize: u * 0.82, opacity: 0.68, whiteSpace: "nowrap", marginTop: u * 0.1 }}>{block.detail}</div> : null}
            </div>
            {block.value ? <div style={{ fontSize: u * 0.95, fontWeight: 600, whiteSpace: "nowrap" }}>{block.value}</div> : null}
            {block.onMs !== undefined ? (
              <div style={{ width: u * 1.5, height: u * 1.5, borderRadius: "50%", display: "grid", placeItems: "center", border: `${u * 0.1}px solid ${mix(line, strong)}`, background: mix("transparent", strong), flexShrink: 0 }}>
                <Check size={u} color="#fff" p={on} />
              </div>
            ) : null}
          </div>
        );
      case "chips":
        return (
          <div style={{ display: "flex", flexWrap: "wrap", gap: u * 0.5 }}>
            {block.options.map((option) => {
              const picked = block.picked?.includes(option) ?? false;
              return (
                <div key={option} style={{ height: u * 2.05, padding: `0 ${u * 0.9}px`, borderRadius: u * 1.1, display: "grid", placeItems: "center", fontSize: u * 0.95, fontWeight: 600, whiteSpace: "nowrap", background: picked ? mix(soft, strong) : soft, color: picked ? mix(ink, "#ffffff") : ink, transform: `scale(${picked ? 1 + 0.06 * Math.sin(Math.PI * on) : 1})` }}>
                  {option}
                </div>
              );
            })}
          </div>
        );
      case "button": {
        const press = Math.sin(Math.PI * since(block.onMs, 320));
        return <div style={{ height: u * 2.8, borderRadius: u * 1.4, display: "grid", placeItems: "center", background: strong, color: "#fff", fontWeight: 700, fontSize: u * 1.1, transform: `scale(${1 - 0.06 * press})`, filter: `brightness(${1 + 0.35 * press})` }}>{block.text}</div>;
      }
      case "message":
        return (
          <div style={{ alignSelf: block.mine ? "flex-end" : "flex-start", maxWidth: "82%", padding: `${u * 0.6}px ${u * 0.95}px`, borderRadius: u * 1.1, [block.mine ? "borderBottomRightRadius" : "borderBottomLeftRadius"]: u * 0.25, background: block.mine ? strong : soft, color: block.mine ? "#fff" : ink, lineHeight: 1.3 }}>
            {block.from ? <div style={{ fontSize: u * 0.75, fontWeight: 700, opacity: 0.7 }}>{block.from}</div> : null}
            {block.text}
          </div>
        );
      case "table":
        return (
          <div style={{ display: "flex", alignItems: "center", height: u * 2.4, padding: `0 ${u * 0.8}px`, borderRadius: u * 0.5, background: block.head ? strong : mix(soft, `color-mix(in srgb, ${spark} 26%, ${surface})`), color: block.head ? "#fff" : ink, fontWeight: block.head ? 700 : 500 }}>
            {block.cells.map((cell, i) => (
              <div key={i} style={{ flex: `${columns[i]} 0 0`, whiteSpace: "nowrap" }}>{cell}</div>
            ))}
            <div style={{ width: u }}>{block.onMs !== undefined ? <Check size={u * 1.1} color={strong} p={on} /> : null}</div>
          </div>
        );
      case "week": {
        const times = [...new Set(block.slots.map((slot) => slot.time))].sort();
        return (
          <div style={{ display: "grid", gridTemplateColumns: `${u * 2.6}px repeat(5, 1fr)`, rowGap: u * 0.4, columnGap: u * 0.3, alignItems: "center" }}>
            <div />
            {DAYS.map((day) => <div key={day} style={{ textAlign: "center", fontSize: u * 0.85, fontWeight: 700, height: u * 1.6, opacity: 0.7 }}>{day}</div>)}
            {times.flatMap((time) => [
              <div key={time} style={{ fontSize: u * 0.75, opacity: 0.65 }}>{time}</div>,
              ...DAYS.map((day) => {
                const slot = block.slots.find((item) => item.day === day && item.time === time);
                const p = slot?.fresh ? ease("back", since(block.onMs ?? 0, 420)) : 1;
                return <div key={day + time} style={{ height: u * 2.1, borderRadius: u * 0.45, border: `1px solid ${line}` }}>{slot ? <div style={{ height: "100%", borderRadius: u * 0.45, display: "grid", placeItems: "center", fontSize: u * 0.8, fontWeight: 700, background: slot.fresh ? spark : soft, transform: `scale(${p})`, opacity: Math.min(1, p * 2) }}>{slot.label}</div> : null}</div>;
              }),
            ])}
          </div>
        );
      }
      case "notice":
        return (
          <div style={{ display: "flex", gap: u * 0.8, alignItems: "center", height: u * (block.detail ? 4 : 2.8), padding: `0 ${u}px`, borderRadius: u * 1.1, background: dark ? "#FFFDF8" : "#fff", color: "#2B2B2B", boxShadow: `0 ${u * 0.3}px ${u * 1.2}px rgba(0,0,0,.18)` }}>
            <div style={{ width: u * 1.9, height: u * 1.9, borderRadius: u * 0.5, background: strong, display: "grid", placeItems: "center", flexShrink: 0 }}><Check size={u * 1.2} color="#fff" p={1} /></div>
            <div>
              <div style={{ fontWeight: 700, fontSize: u * 1.05 }}>{block.title}</div>
              {block.detail ? <div style={{ fontSize: u * 0.88, opacity: 0.7 }}>{block.detail}</div> : null}
            </div>
          </div>
        );
      case "done": {
        const p = ease("back", since(block.fromMs ?? 0, 420));
        return (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: u * 0.8 }}>
            <div style={{ width: u * 4.6, height: u * 4.6, borderRadius: "50%", background: strong, display: "grid", placeItems: "center", transform: `scale(${p})` }}><Check size={u * 2.7} color="#fff" p={since((block.fromMs ?? 0) + 220, 320)} /></div>
            <div style={{ fontFamily: `"${fonts.display}"`, fontWeight: 600, fontSize: u * 1.45 }}>{block.text}</div>
          </div>
        );
      }
    }
  };

  const shell: CSSProperties =
    layer.frame === "phone"
      ? { padding: bezel, borderRadius: width * 0.13, background: "#1d1b1a", boxShadow: "0 34px 60px rgba(0,0,0,.30)" }
      : { borderRadius: layer.frame === "paper" ? width * 0.012 : width * 0.045, boxShadow: "0 24px 48px rgba(0,0,0,.20)" };
  return (
    <div style={{ ...boxStyle(f), width, ...shell }}>
      <div style={{ height, borderRadius: layer.frame === "phone" ? width * 0.105 : "inherit", background: surface, color: ink, fontFamily: `"${fonts.body}"`, fontSize: u, padding: `${u * 1.2}px ${(width - bezel * 2) * 0.08}px`, display: "flex", flexDirection: "column", justifyContent: "space-between", overflow: "hidden", boxSizing: "border-box" }}>
        {layer.header ? <div style={{ textAlign: "center", fontSize: u * 0.95, fontWeight: 700, opacity: 0.66, height: u * 1.5 }}>{layer.header}</div> : null}
        {layer.blocks.map((block, i) => {
          const p = block.fromMs === undefined ? 1 : ease("out", since(block.fromMs, 320));
          return (
            <div key={i} style={{ display: "flex", flexDirection: "column", alignItems: "stretch", opacity: p, transform: `translateY(${(1 - p) * u}px)` }}>
              {view(block)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
