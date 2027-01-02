import { z } from "zod";

/** The self-arranging composition of a studio scene: boxes, words, pictures, screens and free drawings. */

const Color = z.string().regex(/^(#[0-9a-fA-F]{6}|bg|ink|accent|accent2|paper|white|black|none)$/, "color #rrggbb o bg, ink, accent, accent2, paper, white, black, none");
const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,8}$/);
const Size = z.number().min(0).max(1);
const Coord = z.number().min(-4000).max(8000);

/** An instant of the scene: milliseconds from its start, or a spoken word («turno», «turno#2» the second time, «turno+300»). */
export const BoardMoment = z.union([z.number().min(0).max(180_000), z.string().trim().min(1).max(40)]);
export type BoardMoment = z.infer<typeof BoardMoment>;

export const BoardMove = z.object({
  at: BoardMoment,
  ms: z.number().min(1).max(60_000).optional(),
  ease: z.enum(["linear", "in", "out", "inout", "back", "elastic", "expo", "bounce"]).optional(),
  x: Coord.optional(),
  y: Coord.optional(),
  scale: z.number().min(0).max(40).optional(),
  rotate: z.number().min(-3600).max(3600).optional(),
  opacity: Size.optional(),
  draw: Size.optional(),
  fill: Color.optional(),
});
export type BoardMove = z.infer<typeof BoardMove>;

const Timed = { id: Id.optional(), in: BoardMoment.optional(), out: BoardMoment.optional(), moves: z.array(BoardMove).max(12).optional() };
const Stroke = { fill: Color.optional(), stroke: Color.optional(), width: z.number().min(0).max(400).optional(), dash: z.string().regex(/^[\d\s.,]+$/).max(40).optional() };
const Trace = { ...Timed, enter: z.enum(["none", "fade", "pop", "draw"]).optional() };

export type BoardTrace = z.infer<z.ZodObject<typeof Trace>> &
  (
    | ({ k: "path"; d: string } & z.infer<z.ZodObject<typeof Stroke>>)
    | ({ k: "circle"; cx: number; cy: number; r: number } & z.infer<z.ZodObject<typeof Stroke>>)
    | ({ k: "rect"; x0: number; y0: number; w: number; h: number; r?: number | undefined } & z.infer<z.ZodObject<typeof Stroke>>)
    | ({ k: "line"; x1: number; y1: number; x2: number; y2: number } & z.infer<z.ZodObject<typeof Stroke>>)
    | { k: "label"; x0: number; y0: number; t: string; size: number; fill?: string | undefined; font?: "display" | "body" | undefined; anchor?: "start" | "middle" | "end" | undefined; weight?: number | undefined }
    | { k: "g"; items: BoardTrace[]; pivot?: [number, number] | undefined }
    | { k: "repeat"; n: number; cols?: number | undefined; dx?: number | undefined; dy?: number | undefined; stagger?: number | undefined; item: BoardTrace }
  );

export const BoardTrace: z.ZodType<BoardTrace> = z.lazy(() =>
  z.discriminatedUnion("k", [
    z.object({ k: z.literal("path"), ...Trace, d: z.string().regex(/^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\s-]+$/).max(3000), ...Stroke }),
    z.object({ k: z.literal("circle"), ...Trace, cx: Coord, cy: Coord, r: z.number().min(0).max(6000), ...Stroke }),
    z.object({ k: z.literal("rect"), ...Trace, x0: Coord, y0: Coord, w: z.number().min(0).max(8000), h: z.number().min(0).max(8000), r: z.number().min(0).max(4000).optional(), ...Stroke }),
    z.object({ k: z.literal("line"), ...Trace, x1: Coord, y1: Coord, x2: Coord, y2: Coord, ...Stroke }),
    z.object({ k: z.literal("label"), ...Trace, x0: Coord, y0: Coord, t: z.string().min(1).max(80), size: z.number().min(1).max(1200), fill: Color.optional(), font: z.enum(["display", "body"]).optional(), anchor: z.enum(["start", "middle", "end"]).optional(), weight: z.number().min(300).max(900).optional() }),
    z.object({ k: z.literal("g"), ...Trace, items: z.array(BoardTrace).max(120), pivot: z.tuple([Coord, Coord]).optional() }),
    z.object({ k: z.literal("repeat"), ...Trace, n: z.number().int().min(1).max(400), cols: z.number().int().min(1).max(100).optional(), dx: Coord.optional(), dy: Coord.optional(), stagger: z.number().min(0).max(2000).optional(), item: BoardTrace }),
  ]),
);

const Line = z.string().min(1).max(60);
const Shown = { in: BoardMoment.optional(), on: BoardMoment.optional() };
export const BoardBlock = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("title"), ...Shown, text: Line }),
  z.object({ kind: z.literal("text"), ...Shown, text: z.string().min(1).max(120) }),
  z.object({ kind: z.literal("row"), ...Shown, label: Line, detail: Line.optional(), value: z.string().max(20).optional() }),
  z.object({ kind: z.literal("chips"), ...Shown, options: z.array(z.string().min(1).max(30)).min(1).max(12), picked: z.array(z.string().max(30)).max(12).optional() }),
  z.object({ kind: z.literal("button"), ...Shown, text: Line }),
  z.object({ kind: z.literal("message"), ...Shown, text: z.string().min(1).max(160), mine: z.boolean().optional(), from: z.string().max(30).optional() }),
  z.object({ kind: z.literal("table"), ...Shown, cells: z.array(z.string().max(30)).min(1).max(5), head: z.boolean().optional() }),
  z.object({ kind: z.literal("week"), ...Shown, slots: z.array(z.object({ day: z.enum(["Lun", "Mar", "Mié", "Jue", "Vie"]), time: z.string().max(8), label: z.string().max(14), fresh: z.boolean().optional() })).min(1).max(25) }),
  z.object({ kind: z.literal("notice"), ...Shown, title: Line, detail: Line.optional() }),
  z.object({ kind: z.literal("done"), ...Shown, text: Line }),
]);
export type BoardBlock = z.infer<typeof BoardBlock>;

const Align = z.enum(["start", "center", "end", "stretch"]);
const Box = {
  ...Timed,
  enter: z.enum(["none", "fade", "up", "down", "left", "right", "pop", "words", "letters", "type"]).optional(),
  w: Size.optional(),
  h: Size.optional(),
  grow: z.number().min(0).max(10).optional(),
  self: Align.optional(),
  tilt: z.number().min(-180).max(180).optional(),
};
const Container = {
  ...Box,
  gap: z.number().min(0).max(12).optional(),
  pad: z.number().min(0).max(8).optional(),
  align: Align.optional(),
  justify: z.enum(["start", "center", "end", "between", "around"]).optional(),
  bg: Color.optional(),
  radius: z.number().min(0).max(20).optional(),
  border: Color.optional(),
  cols: z.number().int().min(1).max(6).optional(),
};
const Text = {
  ...Box,
  t: z.string().min(1).max(160),
  size: z.number().min(0.6).max(12).optional(),
  font: z.enum(["display", "body"]).optional(),
  weight: z.number().min(300).max(900).optional(),
  color: Color.optional(),
  align: z.enum(["left", "center", "right"]).optional(),
  upper: z.boolean().optional(),
  italic: z.boolean().optional(),
  strike: BoardMoment.optional(),
  mark: Color.optional(),
  leading: z.number().min(0.8).max(2).optional(),
  tracking: z.number().min(-0.1).max(0.6).optional(),
};
const Draw = { ...Box, box: z.tuple([z.number().min(10).max(4000), z.number().min(10).max(4000)]) };
const Count = { ...Box, from: z.number(), to: z.number(), at: BoardMoment, ms: z.number().min(1).max(20_000), size: z.number().min(0.6).max(12).optional(), color: Color.optional(), before: z.string().max(12).optional(), after: z.string().max(16).optional() };
const Image = { ...Box, attachmentId: z.uuid(), fit: z.enum(["cover", "contain"]).optional(), radius: z.number().min(0).max(20).optional(), focus: z.tuple([Size, Size]).optional(), shade: Size.optional() };
const Screen = { ...Box, frame: z.enum(["phone", "card", "paper"]), tone: z.enum(["light", "dark"]).optional(), header: z.string().max(40).optional(), blocks: z.array(BoardBlock).min(1).max(12) };

type Shape<T extends z.ZodRawShape> = z.infer<z.ZodObject<T>>;
export type BoardNode =
  | ({ k: "col" | "row" | "stack" | "grid"; items: BoardNode[] } & Shape<typeof Container>)
  | ({ k: "text" } & Shape<typeof Text>)
  | ({ k: "draw"; items: BoardTrace[] } & Shape<typeof Draw>)
  | ({ k: "count" } & Shape<typeof Count>)
  | ({ k: "image" } & Shape<typeof Image>)
  | ({ k: "screen" } & Shape<typeof Screen>);

export const BoardNode: z.ZodType<BoardNode> = z.lazy(() =>
  z.discriminatedUnion("k", [
    z.object({ k: z.enum(["col", "row", "stack", "grid"]), ...Container, items: z.array(BoardNode).max(40) }),
    z.object({ k: z.literal("text"), ...Text }),
    z.object({ k: z.literal("draw"), ...Draw, items: z.array(BoardTrace).max(160) }),
    z.object({ k: z.literal("count"), ...Count }),
    z.object({ k: z.literal("image"), ...Image }),
    z.object({ k: z.literal("screen"), ...Screen }),
  ]),
);

export type BoardPart = BoardNode | BoardTrace;

/** What is right inside a part: the boxes of a container or the traces of a drawing. */
export function partsIn(part: BoardPart): readonly BoardPart[] {
  if (part.k === "repeat") return [part.item];
  return "items" in part ? part.items : [];
}

/** Every part of a board, from the outside in. */
export function boardParts(board: { root: BoardNode; back?: BoardNode | undefined }): BoardPart[] {
  const walk = (part: BoardPart): BoardPart[] => [part, ...partsIn(part).flatMap(walk)];
  return [...(board.back ? walk(board.back) : []), ...walk(board.root)];
}

/** Gives a name to every part that has none, so one of them can be changed without touching the rest. */
export function nameParts<T extends { root: BoardNode; back?: BoardNode | undefined }>(board: T): T {
  const named = structuredClone(board);
  const used = new Set(boardParts(named).flatMap((part) => part.id ?? []));
  const seen = new Set<string>();
  let next = 1;
  for (const part of boardParts(named)) {
    if (!part.id || seen.has(part.id)) {
      while (used.has(`p${next}`)) next += 1;
      part.id = `p${next}`;
      used.add(part.id);
    }
    seen.add(part.id);
  }
  return named;
}
