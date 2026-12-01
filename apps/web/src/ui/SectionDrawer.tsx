import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

const OPEN_MS = 380;
const MIN_MS = 160;
/** How far a finger moves before the gesture is read as a swipe or a scroll. */
const LOCK_PX = 10;
/** A release faster than this (px per ms) opens or closes whatever the position. */
const FLING = 0.4;
/** Where a gesture never opens the drawer: fields, horizontal scrollers, the call and the photo viewer. */
const BLOCKING = "input, textarea, select, [contenteditable='true'], [data-no-drawer], .transfer-viewer, .call";

/** Whether a drag that ends at `progress` (0 closed, 1 open) moving at `velocity` px/ms leaves the drawer open. */
export function settlesOpen(progress: number, velocity: number): boolean {
  if (velocity > FLING) return true;
  if (velocity < -FLING) return false;
  return progress > 0.5;
}

function blocksSwipe(target: EventTarget | null): boolean {
  for (let node = target instanceof Element ? target : null; node; node = node.parentElement) {
    if (node.matches(BLOCKING)) return true;
    if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
  }
  return false;
}

interface Drag {
  startX: number;
  startY: number;
  from: number;
  width: number;
  locked: boolean;
  lastX: number;
  lastAt: number;
  velocity: number;
  progress: number;
}

interface Props {
  /** Off on wide screens and during a call. */
  enabled: boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
  children: ReactNode;
}

/**
 * The phone's sections drawer. A swipe to the right anywhere opens it and one to the left closes
 * it; the drawer follows the finger and settles by distance and speed, like a native one. The
 * position lives in one CSS variable written outside React, so dragging never re-renders.
 */
export function SectionDrawer({ enabled, open, onOpenChange, children }: Props) {
  const layer = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const settleMs = useRef(OPEN_MS);
  const [shown, setShown] = useState(open);

  const paint = useCallback((progress: number, ms: number | null) => {
    const node = layer.current;
    if (!node) return;
    node.style.setProperty("--drawer-progress", String(progress));
    if (ms !== null) node.style.setProperty("--drawer-ms", `${Math.round(ms)}ms`);
    node.dataset.moving = String(ms === null);
  }, []);

  useLayoutEffect(() => {
    if (open) setShown(true);
    paint(open ? 1 : 0, settleMs.current);
    settleMs.current = OPEN_MS;
    if (!open) return;
    (document.activeElement as HTMLElement | null)?.blur?.();
    panel.current?.focus({ preventScroll: true });
  }, [open, paint]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onOpenChange(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!enabled) return;
    let drag: Drag | null = null;

    const start = (event: TouchEvent) => {
      const touch = event.touches[0];
      drag = null;
      if (event.touches.length !== 1 || !touch || (!open && blocksSwipe(event.target))) return;
      const from = open ? 1 : 0;
      const width = panel.current?.getBoundingClientRect().width || 300;
      drag = { startX: touch.clientX, startY: touch.clientY, from, width, locked: false, lastX: touch.clientX, lastAt: event.timeStamp, velocity: 0, progress: from };
    };

    const move = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!drag || !touch) return;
      const dx = touch.clientX - drag.startX;
      const dy = touch.clientY - drag.startY;
      if (!drag.locked) {
        if (Math.abs(dx) < LOCK_PX && Math.abs(dy) < LOCK_PX) return;
        const sideways = Math.abs(dx) > Math.abs(dy) * 1.2;
        const toward = drag.from === 0 ? dx > 0 : dx < 0;
        if (!sideways || !toward) {
          drag = null;
          return;
        }
        drag.locked = true;
        setShown(true);
      }
      event.preventDefault();
      const elapsed = event.timeStamp - drag.lastAt;
      if (elapsed > 0) drag.velocity = 0.7 * ((touch.clientX - drag.lastX) / elapsed) + 0.3 * drag.velocity;
      drag.lastX = touch.clientX;
      drag.lastAt = event.timeStamp;
      drag.progress = Math.min(1, Math.max(0, drag.from + dx / drag.width));
      paint(drag.progress, null);
    };

    const end = () => {
      const done = drag;
      drag = null;
      if (!done?.locked) return;
      const settled = settlesOpen(done.progress, done.velocity);
      const left = Math.abs((settled ? 1 : 0) - done.progress) * done.width;
      settleMs.current = Math.min(OPEN_MS, Math.max(MIN_MS, left / Math.max(Math.abs(done.velocity), 0.9)));
      if (settled === open) {
        paint(settled ? 1 : 0, settleMs.current);
        settleMs.current = OPEN_MS;
      } else onOpenChange(settled);
    };

    window.addEventListener("touchstart", start, { passive: true });
    window.addEventListener("touchmove", move, { passive: false });
    window.addEventListener("touchend", end);
    window.addEventListener("touchcancel", end);
    return () => {
      window.removeEventListener("touchstart", start);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", end);
      window.removeEventListener("touchcancel", end);
    };
  }, [enabled, open, onOpenChange, paint]);

  if (!enabled) return null;
  return (
    <div ref={layer} className="drawer" data-open={open}>
      <div className="drawer-backdrop" aria-hidden="true" onClick={() => onOpenChange(false)} />
      <nav
        ref={panel}
        className="sidebar drawer-panel"
        aria-label="Secciones"
        tabIndex={-1}
        inert={!open}
        onTransitionEnd={(event) => event.target === panel.current && !open && setShown(false)}
      >
        {shown && children}
      </nav>
    </div>
  );
}
