import { useId, type ReactNode } from "react";

const GLYPHS = {
  speaker: "M3 9v6h4l5 4V5L7 9H3Zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4ZM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6Z",
  bell: "M12 22a2.2 2.2 0 0 0 2.2-2.2h-4.4A2.2 2.2 0 0 0 12 22Zm6-6.2V11a6 6 0 0 0-4.5-5.8V4.5a1.5 1.5 0 0 0-3 0v.7A6 6 0 0 0 6 11v4.8l-2 2v1h16v-1l-2-2Z",
  mic: "M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V22h2v-3.08A7 7 0 0 0 19 12h-2Z",
  exit: "M10 4H5v16h5v-2H7V6h3V4Zm5.6 4.4L14.2 9.8 15.4 11H9v2h6.4l-1.2 1.2 1.4 1.4L19.2 12l-3.6-3.6Z",
  lock: "M5 10h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V11a1 1 0 0 1 1-1Zm2 0V7a5 5 0 0 1 10 0v3h-2V7a3 3 0 0 0-6 0v3H7Z",
  people: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm7 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM2 20c0-3.3 3.1-6 7-6s7 2.7 7 6H2Zm15.5 0c0-1.9-.7-3.6-1.9-4.9.4-.1.9-.1 1.4-.1 2.8 0 5 1.8 5 4v1h-4.5Z",
  phone: "M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm0 3v13h8V5H8Zm3 14.5h2v1h-2v-1Z",
  pin: "M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7Zm0 9.6a2.6 2.6 0 1 1 0-5.2 2.6 2.6 0 0 1 0 5.2Z",
} as const;

export type RowGlyph = keyof typeof GLYPHS;
export type RowTone = "blue" | "green" | "orange" | "red" | "violet";

/** The small colored tile at the start of a settings row. */
export function RowIcon({ glyph, tone = "blue" }: { glyph: RowGlyph; tone?: RowTone }) {
  return (
    <span className="row-icon" data-tone={tone} aria-hidden="true">
      <svg viewBox="0 0 24 24" width={18} height={18}>
        <path fill="currentColor" d={GLYPHS[glyph]} />
      </svg>
    </span>
  );
}

/** A titled block of settings: every section of Configuración looks and spaces the same. */
export function SettingsSection({ title, caption, children }: { title: string; caption?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="set-section" aria-labelledby={id}>
      <header className="set-head">
        <h3 id={id}>{title}</h3>
        {caption && <p>{caption}</p>}
      </header>
      {children}
    </section>
  );
}
