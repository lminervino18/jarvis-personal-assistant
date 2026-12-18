import { Fragment, type ReactNode } from "react";
import { safeHref } from "../format.js";
import { CodeBlock, DeliverableBlock, MailBlock, TableBlock } from "./blocks.js";

type Block =
  | { kind: "paragraph"; lines: string[] }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: string[] }
  | { kind: "quote"; lines: string[] }
  | { kind: "code"; language: string; text: string; closed: boolean }
  | { kind: "deliverable"; label: string; text: string; closed: boolean }
  | { kind: "mail"; label: string; subject: string; body: string; closed: boolean }
  | { kind: "table"; header: string[]; rows: string[][] };

const FENCE_OPEN = /^\s*```\s*([\p{L}\p{N}_+-]*)[ \t]*(.*)$/u;
const FENCE_CLOSE = /^\s*```\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*•+]\s+(.*)$/;
const NUMBERED = /^\s*(\d+)[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const SUBJECT = /^\s*(?:asunto|subject)\s*:\s*(.*)$/i;

/**
 * The fenced blocks JARVIS writes on purpose: ```mensaje Etiqueta for a text to send as it is, and
 * ```mail Etiqueta for a mail whose first line is «Asunto: …». Any other tag is code in that language.
 */
const DELIVERABLE_TAGS = new Set(["mensaje", "texto", "message", "text"]);
const MAIL_TAGS = new Set(["mail", "email", "correo"]);

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());
}

function fenced(tag: string, label: string, body: string[], closed: boolean): Block {
  const text = body.join("\n");
  if (DELIVERABLE_TAGS.has(tag)) return { kind: "deliverable", label, text, closed };
  if (!MAIL_TAGS.has(tag)) return { kind: "code", language: tag, text, closed };
  const first = body.findIndex((line) => line.trim());
  const subject = first >= 0 ? SUBJECT.exec(body[first] as string) : null;
  if (!subject) return { kind: "mail", label, subject: "", body: text.trim(), closed };
  return { kind: "mail", label, subject: (subject[1] as string).trim(), body: body.slice(first + 1).join("\n").trim(), closed };
}

/** Splits assistant text into Markdown blocks: paragraphs, headings, lists, quotes, code, texts to send, mails and tables. */
export function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] as string;
    if (!line.trim()) {
      index++;
      continue;
    }
    const fence = FENCE_OPEN.exec(line);
    if (fence) {
      const body: string[] = [];
      index++;
      while (index < lines.length && !FENCE_CLOSE.test(lines[index] as string)) body.push(lines[index++] as string);
      const closed = index < lines.length;
      index++;
      blocks.push(fenced((fence[1] as string).toLowerCase(), (fence[2] as string).trim(), body, closed));
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: (heading[1] as string).length, text: heading[2] as string });
      index++;
      continue;
    }
    if (TABLE_ROW.test(line) && TABLE_RULE.test(lines[index + 1] ?? "")) {
      const header = cells(line);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && TABLE_ROW.test(lines[index] as string)) rows.push(cells(lines[index++] as string));
      blocks.push({ kind: "table", header, rows });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (bullet || numbered) {
      const ordered = !bullet;
      const items: string[] = [];
      while (index < lines.length) {
        const current = lines[index] as string;
        const match = ordered ? NUMBERED.exec(current) : BULLET.exec(current);
        if (match) {
          items.push((ordered ? match[2] : match[1]) as string);
        } else if (current.trim() && /^\s{2,}/.test(current) && items.length) {
          items[items.length - 1] += ` ${current.trim()}`;
        } else {
          break;
        }
        index++;
      }
      blocks.push({ kind: "list", ordered, start: numbered ? Number(numbered[1]) : 1, items });
      continue;
    }
    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && QUOTE.test(lines[index] as string)) quoted.push((QUOTE.exec(lines[index++] as string) as RegExpExecArray)[1] as string);
      blocks.push({ kind: "quote", lines: quoted });
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index] as string;
      if (!current.trim() || FENCE_OPEN.test(current) || HEADING.test(current) || BULLET.test(current) || NUMBERED.test(current) || QUOTE.test(current)) break;
      if (TABLE_ROW.test(current) && TABLE_RULE.test(lines[index + 1] ?? "")) break;
      paragraph.push(current);
      index++;
    }
    blocks.push({ kind: "paragraph", lines: paragraph });
  }
  return blocks;
}

/**
 * While a reply is still arriving, a table row being written or a header still waiting for its rule
 * would show as stray pipes and then jump into a table; they wait until they settle.
 */
export function settledText(text: string): string {
  let lines = text.split("\n");
  for (let pass = 0; pass < 3; pass++) {
    const last = lines.at(-1) ?? "";
    const previous = lines.at(-2) ?? "";
    const rowInProgress = /^\s*\|/.test(last) && !TABLE_ROW.test(last) && !TABLE_RULE.test(last);
    const headerWaiting = TABLE_ROW.test(last) && !TABLE_ROW.test(previous) && !TABLE_RULE.test(previous);
    if (!rowInProgress && !headerWaiting) break;
    lines = lines.slice(0, -1);
  }
  return lines.join("\n");
}

const INLINE =
  /`([^`\n]+)`|\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|(?<![\p{L}\p{N}])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])_(?!\s)([^_\n]+?)(?<!\s)_(?![\p{L}\p{N}])|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"»])/gu;

const MAX_URL_LABEL = 48;

/** A bare link shown by its site and path, shortened when long; the link itself stays whole. */
export function urlLabel(url: string): string {
  const shown = url.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "");
  return shown.length > MAX_URL_LABEL ? `${shown.slice(0, MAX_URL_LABEL - 1)}…` : shown;
}

function link(href: string, children: ReactNode, key: number, title?: string): ReactNode {
  const safe = safeHref(href);
  if (!safe) return <Fragment key={key}>{children}</Fragment>;
  return (
    <a key={key} href={safe} target="_blank" rel="noopener noreferrer" title={title}>
      {children}
    </a>
  );
}

/** Bold, italics, strikethrough, inline code and links inside one line, as React elements (never HTML). */
export function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(INLINE)) {
    const start = match.index ?? 0;
    if (start > last) nodes.push(text.slice(last, start));
    const [, code, bold, boldUnderscore, strike, italic, italicUnderscore, label, href, url] = match;
    if (code !== undefined) nodes.push(<code key={key++}>{code}</code>);
    else if (bold !== undefined || boldUnderscore !== undefined) nodes.push(<strong key={key++}>{renderInline((bold ?? boldUnderscore) as string)}</strong>);
    else if (strike !== undefined) nodes.push(<s key={key++}>{renderInline(strike)}</s>);
    else if (italic !== undefined || italicUnderscore !== undefined) nodes.push(<em key={key++}>{renderInline((italic ?? italicUnderscore) as string)}</em>);
    else if (label !== undefined && href !== undefined) nodes.push(link(href, renderInline(label), key++));
    else if (url !== undefined) nodes.push(link(url, urlLabel(url), key++, url));
    last = start + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/** One line without its Markdown marks; a link keeps its address next to its label. */
export function plainInline(text: string): string {
  return text.replace(INLINE, (_whole, code, bold, boldUnderscore, strike, italic, italicUnderscore, label, href, url) => {
    if (code !== undefined) return code;
    const inner = bold ?? boldUnderscore ?? strike ?? italic ?? italicUnderscore;
    if (inner !== undefined) return plainInline(inner);
    if (label !== undefined && href !== undefined) return label === href ? href : `${plainInline(label)} (${href})`;
    return url ?? "";
  });
}

function inlineLinks(text: string): string[] {
  return [...text.matchAll(INLINE)].flatMap((match) => {
    const [, code, bold, boldUnderscore, strike, italic, italicUnderscore, , href, url] = match;
    if (code !== undefined) return [];
    const inner = bold ?? boldUnderscore ?? strike ?? italic ?? italicUnderscore;
    if (inner !== undefined) return inlineLinks(inner);
    const link = href ?? url;
    return link && /^https?:\/\//i.test(link) ? [link] : [];
  });
}

function proseLines(block: Block): string[] {
  switch (block.kind) {
    case "paragraph":
    case "quote":
      return block.lines;
    case "heading":
      return [block.text];
    case "list":
      return block.items;
    case "table":
      return [...block.header, ...block.rows.flat()];
    default:
      return [];
  }
}

const PREVIEWED_LINKS = 2;

/**
 * The first distinct web links JARVIS wrote in its own words, bare or as Markdown, for their previews.
 * Links inside code, texts ready to send and mails are left out: they are content, not references.
 * So are links to the app itself (`ownOrigin`).
 */
export function previewableLinks(text: string, ownOrigin?: string): string[] {
  const links = new Set<string>();
  for (const href of parseBlocks(text).flatMap(proseLines).flatMap(inlineLinks)) {
    const safe = safeHref(href);
    if (safe && new URL(safe).origin !== ownOrigin && links.size < PREVIEWED_LINKS) links.add(safe);
  }
  return [...links];
}

function plainBlock(block: Block): string {
  switch (block.kind) {
    case "paragraph":
    case "quote":
      return block.lines.map(plainInline).join("\n");
    case "heading":
      return plainInline(block.text);
    case "list":
      return block.items.map((item, at) => `${block.ordered ? `${block.start + at}.` : "-"} ${plainInline(item)}`).join("\n");
    case "code":
    case "deliverable":
      return block.text;
    case "mail":
      return block.subject ? `Asunto: ${block.subject}\n\n${block.body}` : block.body;
    case "table":
      return [block.header, ...block.rows].map((row) => row.map(plainInline).join("\t")).join("\n");
  }
}

/** The reply as plain text, the way it reads, for copying it whole. */
export function plainText(text: string): string {
  return parseBlocks(text).map(plainBlock).join("\n\n");
}

function lines(texts: string[]): ReactNode[] {
  return texts.flatMap((line, index) => (index ? [<br key={`br${index}`} />, ...renderInline(line)] : renderInline(line)));
}

function BlockView({ block, end }: { block: Block; end: ReactNode }) {
  switch (block.kind) {
    case "paragraph":
      return (
        <p>
          {lines(block.lines)}
          {end}
        </p>
      );
    case "heading":
      return (
        <p className={`md-heading md-h${Math.min(block.level, 3)}`} role="heading" aria-level={Math.min(block.level + 2, 6)}>
          {renderInline(block.text)}
          {end}
        </p>
      );
    case "list": {
      const items = block.items.map((item, at) => (
        <li key={at}>
          {renderInline(item)}
          {at === block.items.length - 1 ? end : null}
        </li>
      ));
      return block.ordered ? <ol start={block.start}>{items}</ol> : <ul>{items}</ul>;
    }
    case "quote":
      return (
        <blockquote>
          {lines(block.lines)}
          {end}
        </blockquote>
      );
    case "code":
      return <CodeBlock language={block.language} text={block.text} closed={block.closed} />;
    case "deliverable":
      return <DeliverableBlock label={block.label} text={block.text} closed={block.closed} />;
    case "mail":
      return <MailBlock label={block.label} subject={block.subject} body={block.body} closed={block.closed} />;
    case "table":
      return <TableBlock header={block.header} rows={block.rows} plain={plainInline} render={renderInline} />;
  }
}

/**
 * Assistant text with its Markdown shown as formatting; `tail` (the typing cursor) goes at the end of the
 * last text block. While `streaming`, half-written table lines wait until they settle.
 */
export function Markdown({ text, tail, streaming = false }: { text: string; tail?: ReactNode; streaming?: boolean }) {
  const blocks = parseBlocks(streaming ? settledText(text) : text);
  return (
    <>
      {blocks.map((block, index) => (
        <BlockView key={index} block={block} end={index === blocks.length - 1 ? tail : null} />
      ))}
    </>
  );
}
