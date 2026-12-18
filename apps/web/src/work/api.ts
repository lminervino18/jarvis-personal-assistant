import { formatTime } from "../agenda/api.js";

export type Column = "possible" | "sent" | "meeting" | "building" | "delivered" | "paid";
export type MoveTarget = Column | "lost";

export interface BoardCard {
  id: string;
  column: Column;
  source: string;
  kind: "job" | "invitation" | "message";
  title: string;
  summary: string;
  reason: string;
  budget: string | null;
  score: number;
  url: string | null;
  proposal: string | null;
  amountUsd: number | null;
  meeting: { startUtc: string; location: string | null } | null;
  emailedTo: string | null;
  repliedAt: string | null;
  needsOwner: boolean;
  foundAt: string;
  updatedAt: string;
}

export interface Board {
  cards: BoardCard[];
  paidThisMonthUsd: number;
  month: string;
}

export const COLUMNS: { id: Column; label: string }[] = [
  { id: "possible", label: "Posibles" },
  { id: "sent", label: "Propuesta enviada" },
  { id: "meeting", label: "En reunión" },
  { id: "building", label: "En producción" },
  { id: "delivered", label: "Entregado" },
  { id: "paid", label: "Cobrado" },
];

export const MOVE_LABELS: Record<MoveTarget, string> = {
  possible: "Posibles",
  sent: "La mandé",
  meeting: "Reunión",
  building: "En producción",
  delivered: "Entregado",
  paid: "Cobrado",
  lost: "Perdido",
};

async function request(url: string, init: RequestInit = {}): Promise<Response | null> {
  const response = await fetch(url, { credentials: "same-origin", ...init }).catch(() => null);
  return response?.ok ? response : null;
}

export async function fetchBoard(): Promise<Board | null> {
  const response = await request("/api/work/board");
  return response ? ((await response.json()) as Board) : null;
}

export async function moveCard(id: string, to: MoveTarget, extras: { amountUsd?: number; meetingAt?: string } = {}): Promise<boolean> {
  const body = JSON.stringify({ to, ...extras });
  return (await request(`/api/work/leads/${encodeURIComponent(id)}/move`, { method: "POST", headers: { "content-type": "application/json" }, body })) !== null;
}

/** The cards of each column, in the board's order. */
export function byColumn(cards: readonly BoardCard[]): Record<Column, BoardCard[]> {
  const columns = Object.fromEntries(COLUMNS.map((column) => [column.id, [] as BoardCard[]])) as Record<Column, BoardCard[]>;
  for (const card of cards) columns[card.column].push(card);
  return columns;
}

/** The moves a card offers: every other column, and losing it. */
export function movesFor(card: Pick<BoardCard, "column">): MoveTarget[] {
  return [...COLUMNS.map((column) => column.id).filter((id) => id !== card.column), "lost"];
}

export function formatUsd(amount: number): string {
  return `USD ${amount.toLocaleString("es-AR")}`;
}

/** «mié 10, 18:00» in the device's zone. */
export function formatWhen(iso: string): string {
  const date = new Date(iso);
  const day = date.toLocaleDateString("es-AR", { weekday: "short", day: "numeric" }).replace(".", "");
  return `${day}, ${formatTime(iso)}`;
}

/** What a card says under its title. */
export function cardMeta(card: BoardCard): string {
  if (card.column === "paid" && card.amountUsd) return `${card.source} · ${formatUsd(card.amountUsd)} cobrados`;
  const parts = [card.source];
  if (card.kind === "invitation") parts.push("Invitación");
  if (card.kind === "message") parts.push("Mensaje");
  if (card.needsOwner) parts.push("Te toca responder");
  else if (card.repliedAt) parts.push("Respondió");
  else if (card.emailedTo) parts.push("Mail enviado");
  if (card.budget) parts.push(card.budget);
  if (card.column === "possible" && card.kind === "job") parts.push(`${card.score}/100`);
  return parts.join(" · ");
}

/** The meetings still to come, the soonest first. */
export function upcomingMeetings(cards: readonly BoardCard[], now: Date): BoardCard[] {
  return cards
    .filter((card) => card.column === "meeting" && card.meeting && Date.parse(card.meeting.startUtc) >= now.getTime() - 30 * 60_000)
    .sort((a, b) => Date.parse(a.meeting!.startUtc) - Date.parse(b.meeting!.startUtc));
}
