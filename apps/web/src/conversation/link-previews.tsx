import type { LinkPreview } from "@jarvis/contracts";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { CopyAction, ShareAction } from "./blocks.js";
import { knownLinkPreview, loadLinkPreview } from "./link-preview-api.js";
import { previewableLinks } from "./markdown.js";

interface Shown {
  link: string;
  preview: LinkPreview;
}

const NEAR_MARGIN = "600px 0px";

function shownFrom(links: string[], previews: (LinkPreview | null | undefined)[]): Shown[] {
  return links.flatMap((link, index) => {
    const preview = previews[index];
    return preview ? [{ link, preview }] : [];
  });
}

/** True once the element comes near the screen, so a long history does not ask for every preview at once. */
function useNearScreen(element: RefObject<HTMLElement | null>, wanted: boolean): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const target = element.current;
    if (near || !wanted || !target) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true);
    }, { rootMargin: NEAR_MARGIN });
    observer.observe(target);
    return () => observer.disconnect();
  }, [element, near, wanted]);
  return near;
}

function siteLine(preview: LinkPreview): string {
  const name = preview.siteName?.trim();
  return name && name.toLowerCase() !== preview.site.toLowerCase() ? `${name} · ${preview.site}` : preview.site;
}

/** One link as its page describes itself, with the link itself to open, copy or share. */
export function LinkPreviewCard({ link, preview }: Shown) {
  const [pictured, setPictured] = useState(Boolean(preview.image));
  return (
    <article className="link-preview surface" data-pictured={pictured} aria-label={`Vista previa: ${preview.title}`}>
      {pictured && <img className="link-preview-image" src={preview.image} alt="" loading="lazy" decoding="async" onError={() => setPictured(false)} />}
      <div className="link-preview-text">
        <p className="link-preview-site">{siteLine(preview)}</p>
        <p className="link-preview-title">{preview.title}</p>
        {preview.description && <p className="link-preview-description">{preview.description}</p>}
      </div>
      <div className="link-preview-actions block-actions">
        <a className="tone-pill block-action" href={link} target="_blank" rel="noopener noreferrer" aria-label={`Abrir ${preview.title}`}>
          Abrir
        </a>
        <CopyAction text={link} label="Copiar link" />
        <ShareAction content={{ title: preview.title, url: link }} />
      </div>
    </article>
  );
}

/**
 * Previews of the first links in a finished assistant message, asked for once it comes near the screen.
 * Nothing takes room until a preview arrives, and a link without one stays only in the text.
 */
export function LinkPreviews({ text }: { text: string }) {
  const links = useMemo(() => previewableLinks(text, typeof window === "undefined" ? undefined : window.location.origin), [text]);
  const [shown, setShown] = useState(() => shownFrom(links, links.map(knownLinkPreview)));
  const anchor = useRef<HTMLDivElement>(null);
  const near = useNearScreen(anchor, links.length > 0);

  useEffect(() => {
    if (!near) return;
    let current = true;
    void Promise.all(links.map(loadLinkPreview)).then((previews) => {
      if (current) setShown(shownFrom(links, previews));
    });
    return () => {
      current = false;
    };
  }, [near, links]);

  if (links.length === 0) return null;
  return (
    <div ref={anchor} className="link-previews">
      {shown.map((item) => (
        <LinkPreviewCard key={item.link} {...item} />
      ))}
    </div>
  );
}
