import { useId, useState, type ReactNode } from "react";

const GLYPHS = {
  speaker: "M3 9v6h4l5 4V5L7 9H3Zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4ZM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6Z",
  bell: "M12 22a2.2 2.2 0 0 0 2.2-2.2h-4.4A2.2 2.2 0 0 0 12 22Zm6-6.2V11a6 6 0 0 0-4.5-5.8V4.5a1.5 1.5 0 0 0-3 0v.7A6 6 0 0 0 6 11v4.8l-2 2v1h16v-1l-2-2Z",
  mic: "M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V22h2v-3.08A7 7 0 0 0 19 12h-2Z",
  exit: "M10 4H5v16h5v-2H7V6h3V4Zm5.6 4.4L14.2 9.8 15.4 11H9v2h6.4l-1.2 1.2 1.4 1.4L19.2 12l-3.6-3.6Z",
  lock: "M5 10h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V11a1 1 0 0 1 1-1Zm2 0V7a5 5 0 0 1 10 0v3h-2V7a3 3 0 0 0-6 0v3H7Z",
  people: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm7 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM2 20c0-3.3 3.1-6 7-6s7 2.7 7 6H2Zm15.5 0c0-1.9-.7-3.6-1.9-4.9.4-.1.9-.1 1.4-.1 2.8 0 5 1.8 5 4v1h-4.5Z",
  phone: "M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm0 3v13h8V5H8Zm3 14.5h2v1h-2v-1Z",
  pin: "M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7Zm0 9.6a2.6 2.6 0 1 1 0-5.2 2.6 2.6 0 0 1 0 5.2Z",
  chip: "M15 9H9v6h6V9Zm-2 4h-2v-2h2v2Zm8-2V9h-2V7a2 2 0 0 0-2-2h-2V3h-2v2h-2V3H9v2H7a2 2 0 0 0-2 2v2H3v2h2v2H3v2h2v2a2 2 0 0 0 2 2h2v2h2v-2h2v2h2v-2h2a2 2 0 0 0 2-2v-2h2v-2h-2v-2h2Zm-4 6H7V7h10v10Z",
  link: "M3.9 12a3.1 3.1 0 0 1 3.1-3.1h4V7H7a5 5 0 0 0 0 10h4v-1.9H7A3.1 3.1 0 0 1 3.9 12ZM8 13h8v-2H8v2Zm9-6h-4v1.9h4a3.1 3.1 0 0 1 0 6.2h-4V17h4a5 5 0 0 0 0-10Z",
  devices: "M4 6h18V4H4a2 2 0 0 0-2 2v11H0v3h14v-3H4V6Zm19 2h-6a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1Zm-1 9h-4v-7h4v7Z",
  person: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-2.7 0-8 1.3-8 4v2h16v-2c0-2.7-5.3-4-8-4Z",
  browser: "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm0 4v10h16V8H4Zm2-2.2a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6Zm3 0a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6Z",
  moon: "M12.3 2C6.6 1.8 2 6.4 2 12a10 10 0 0 0 18.7 5c-7.5-.3-12.1-8.5-8.4-15Z",
  bellOff: "M20 18.7 5.3 3.5 4 4.8l2.8 2.8A7 7 0 0 0 6 11v5l-2 2v1h13.7l2 2 1.3-1.3-1-1ZM12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2Zm6-7.3V11c0-3.1-1.6-5.6-4.5-6.3V4a1.5 1.5 0 0 0-3 0v.7l-.7.2L18 14.7Z",
} as const;

export type RowGlyph = keyof typeof GLYPHS;
export type RowTone = "blue" | "green" | "orange" | "red" | "violet" | "cyan" | "gray";

/** A glyph drawn in the current text color. */
export function Glyph({ glyph, size = 18 }: { glyph: RowGlyph; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path fill="currentColor" d={GLYPHS[glyph]} />
    </svg>
  );
}

/** The small colored tile at the start of a settings row. */
export function RowIcon({ glyph, tone = "blue" }: { glyph: RowGlyph; tone?: RowTone }) {
  return (
    <span className="row-icon" data-tone={tone} aria-hidden="true">
      <Glyph glyph={glyph} />
    </span>
  );
}

export type DotStatus = "on" | "warning" | "off" | "idle";

/** A status said with a color next to a name: green on, orange in trouble, red off. The word is only for screen readers. */
export function StatusDot({ status, label }: { status: DotStatus; label: string }) {
  return <span className="status-dot" data-status={status} role="img" aria-label={label} title={label} />;
}

const OPEN_KEY = "jarvis.settings.open";

function openSections(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function rememberOpen(id: string, open: boolean): void {
  const others = openSections().filter((item) => item !== id);
  try {
    localStorage.setItem(OPEN_KEY, JSON.stringify(open ? [...others, id] : others));
  } catch {
    return;
  }
}

/**
 * A section of Configuración that opens and closes from its header, which always says what it holds.
 * Which sections are open is remembered on this device.
 */
export function SettingsSection({ id, title, caption, glyph, tone, children }: { id: string; title: string; caption?: string; glyph: RowGlyph; tone: RowTone; children: ReactNode }) {
  const [open, setOpen] = useState(() => openSections().includes(id));
  const headId = useId();
  const bodyId = useId();
  const toggle = () => {
    rememberOpen(id, !open);
    setOpen(!open);
  };
  return (
    <section className="set-section" data-open={open} data-tone={tone}>
      <h3 className="set-head">
        <button type="button" id={headId} className="set-toggle" aria-expanded={open} aria-controls={bodyId} onClick={toggle}>
          <span className="set-glyph" data-tone={tone}>
            <Glyph glyph={glyph} size={20} />
          </span>
          <span className="set-title">
            <span>{title}</span>
            {caption && <small>{caption}</small>}
          </span>
          <svg className="set-chevron" viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
      </h3>
      <div id={bodyId} className="set-body" role="region" aria-labelledby={headId} inert={!open}>
        <div className="set-body-inner">{children}</div>
      </div>
    </section>
  );
}
