export const MAX_MESSAGES = 40;
export const MARGIN = 12;
export const SIZE = { width: 360, height: 460 };

export const emptyThread = () => ({ id: null, messages: [], status: { phase: "idle", label: "" } });

export function withMessage(thread, role, text, at = Date.now()) {
  return { ...thread, messages: [...thread.messages, { role, text, at }].slice(-MAX_MESSAGES) };
}

export function withStatus(thread, phase, label = "") {
  return { ...thread, status: { phase, label } };
}

const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));

export function placeWidget(pos, view, size) {
  const maxX = view.width - size.width - MARGIN;
  const maxY = view.height - size.height - MARGIN;
  return { x: Math.round(clamp(pos.fx * (maxX - MARGIN) + MARGIN, MARGIN, maxX)), y: Math.round(clamp(pos.fy * (maxY - MARGIN) + MARGIN, MARGIN, maxY)) };
}

export function positionFrom(point, view, size) {
  const maxX = view.width - size.width - MARGIN;
  const maxY = view.height - size.height - MARGIN;
  const fraction = (value, max) => (max - MARGIN <= 0 ? 1 : clamp((value - MARGIN) / (max - MARGIN), 0, 1));
  return { fx: fraction(point.x, maxX), fy: fraction(point.y, maxY) };
}

export const DEFAULT_POSITION = { fx: 1, fy: 1 };

export function shouldCapture({ step, active, wantScreen, previousFailed, elements }) {
  if (!wantScreen || !active) return false;
  return step === 0 || step % 3 === 0 || previousFailed || elements === 0;
}

export function tabLabel(tab) {
  return `${tab.title || "sin título"} — ${tab.url}`.slice(0, 200);
}

export const MIN_CARD = { width: 300, height: 260 };
export const LARGE_CARD = { width: 520, height: 640 };

export function clampCard(card, view) {
  return {
    width: Math.round(clamp(card.width, MIN_CARD.width, view.width - MARGIN * 2)),
    height: Math.round(clamp(card.height, MIN_CARD.height, view.height - MARGIN * 2)),
  };
}

export function resizeFrom(start, delta, grip, view) {
  const card = clampCard({ width: start.width + (grip.left ? -delta.x : delta.x), height: start.height + (grip.top ? -delta.y : delta.y) }, view);
  return { card, point: { x: grip.left ? start.x + start.width - card.width : start.x, y: grip.top ? start.y + start.height - card.height : start.y } };
}
