import { useEffect, useState, type ReactNode } from "react";
import { copyText, shareContent, type Shareable } from "../ui/clipboard.js";

const FEEDBACK_MS = 2000;

type Feedback = "idle" | "done" | "failed";

function useFeedback(): [Feedback, (value: Feedback) => void] {
  const [state, setState] = useState<Feedback>("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [state]);
  return [state, setState];
}

/** A pill that copies exactly `text` and says so; it never copies the interface around it. */
export function CopyAction({ text, label = "Copiar", disabled }: { text: string; label?: string; disabled?: boolean }) {
  const [state, setState] = useFeedback();
  return (
    <button type="button" className="tone-pill block-action" disabled={disabled} onClick={() => void copyText(text).then((done) => setState(done ? "done" : "failed"))}>
      <span aria-live="polite">{state === "done" ? "Copiado" : state === "failed" ? "No se pudo copiar" : label}</span>
    </button>
  );
}

/** Opens the share sheet with only this content; without one it copies, and says which happened. */
export function ShareAction({ content, disabled }: { content: Shareable; disabled?: boolean }) {
  const [state, setState] = useFeedback();
  const [copied, setCopied] = useState(false);
  const share = async () => {
    const outcome = await shareContent(content);
    setCopied(outcome === "copied");
    setState(outcome === "failed" ? "failed" : outcome === "copied" ? "done" : "idle");
  };
  return (
    <button type="button" className="tone-pill block-action" disabled={disabled} onClick={() => void share()}>
      <span aria-live="polite">{state === "done" && copied ? "Copiado para pegar" : state === "failed" ? "No se pudo compartir" : "Compartir"}</span>
    </button>
  );
}

function BlockHead({ title, children }: { title: string; children: ReactNode }) {
  return (
    <header className="block-head">
      <span className="block-title">{title}</span>
      <span className="block-actions">{children}</span>
    </header>
  );
}

function Writing({ closed }: { closed: boolean }) {
  return closed ? null : <p className="block-writing">Escribiendo…</p>;
}

/** A text ready to send somewhere: read in full, copied or shared as it is, apart from JARVIS's comments. */
export function DeliverableBlock({ label, text, closed }: { label: string; text: string; closed: boolean }) {
  return (
    <figure className="deliverable surface" data-tone="cyan" aria-label={label || "Texto listo para enviar"}>
      <BlockHead title={label || "Listo para enviar"}>
        <CopyAction text={text} disabled={!closed} />
        <ShareAction content={{ text }} disabled={!closed} />
      </BlockHead>
      <div className="deliverable-text">{text}</div>
      <Writing closed={closed} />
    </figure>
  );
}

function mailto(subject: string, body: string): string {
  const query = new URLSearchParams();
  if (subject) query.set("subject", subject);
  query.set("body", body);
  return `mailto:?${query.toString().replace(/\+/g, "%20")}`;
}

/** A mail to send: subject and body apart, each copied on its own; «Borrador» opens the mail app without recipients and sends nothing. */
export function MailBlock({ label, subject, body, closed }: { label: string; subject: string; body: string; closed: boolean }) {
  return (
    <figure className="deliverable mail surface" data-tone="blue" aria-label={label || "Mail"}>
      <BlockHead title={label || "Mail"}>
        {closed ? (
          <a className="tone-pill block-action" href={mailto(subject, body)}>
            Borrador
          </a>
        ) : (
          <span className="tone-pill block-action" aria-disabled="true">
            Borrador
          </span>
        )}
        <ShareAction content={{ title: subject || undefined, text: subject ? `${subject}\n\n${body}` : body }} disabled={!closed} />
      </BlockHead>
      {subject && (
        <div className="mail-subject">
          <span className="mail-field">Asunto</span>
          <span className="mail-value">{subject}</span>
          <CopyAction text={subject} disabled={!closed} />
        </div>
      )}
      <div className="mail-body">
        <span className="mail-field">Cuerpo</span>
        <CopyAction text={body} disabled={!closed} />
      </div>
      <div className="deliverable-text">{body}</div>
      <Writing closed={closed} />
    </figure>
  );
}

/** Real code, with its language and a copy that keeps every character. */
export function CodeBlock({ language, text, closed }: { language: string; text: string; closed: boolean }) {
  return (
    <figure className="code-block">
      <BlockHead title={language || "Código"}>
        <CopyAction text={text} disabled={!closed} />
      </BlockHead>
      <pre>
        <code>{text}</code>
      </pre>
    </figure>
  );
}

const NUMERIC = /^[-+]?(?:US\$|U\$S|AR\$|\$|€|£)?\s?[\d.,]+\s?(?:%|USD|ARS|EUR)?$/i;

/** Columns whose every value is a number or an amount, so they line up to the right. */
export function numericColumns(rows: string[][], width: number): boolean[] {
  return Array.from({ length: width }, (_, column) => {
    const values = rows.map((row) => (row[column] ?? "").trim()).filter(Boolean);
    return values.length > 0 && values.every((value) => NUMERIC.test(value));
  });
}

/** The table as tab-separated lines, which a spreadsheet pastes into cells. */
export function tableAsTsv(header: string[], rows: string[][]): string {
  const clean = (cell: string) => cell.replace(/[\t\n]+/g, " ").trim();
  return [header, ...rows].map((row) => row.map(clean).join("\t")).join("\n");
}

/** A table that wraps long text, lines up numbers and scrolls inside itself on a phone; it copies as a spreadsheet would paste it. */
export function TableBlock({ header, rows, plain, render }: { header: string[]; rows: string[][]; plain: (cell: string) => string; render: (cell: string) => ReactNode }) {
  const numeric = numericColumns(rows, header.length);
  return (
    <figure className="table-block">
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Tabla">
        <table className="md-table">
          <thead>
            <tr>
              {header.map((cell, at) => (
                <th key={at} scope="col" data-numeric={numeric[at]}>
                  {render(cell)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, at) => (
              <tr key={at}>
                {header.map((_, column) => (
                  <td key={column} data-numeric={numeric[column]}>
                    {render(row[column] ?? "")}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <footer className="table-foot">
        <CopyAction text={tableAsTsv(header.map(plain), rows.map((row) => row.map(plain)))} label="Copiar tabla" />
      </footer>
    </figure>
  );
}
