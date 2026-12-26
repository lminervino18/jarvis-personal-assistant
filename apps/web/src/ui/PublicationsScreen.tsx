import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useDialogFocus } from "../hooks.js";
import { categoryOf, deletePublication, deleteWarning, fetchPublications, KIND_LABELS, keepPublication, publicationMeta, tabsFor, type Category, type Publication } from "../publications/api.js";
import { convertTransfer, deleteTransfer, previewUrl, shareTransfer, type TransferFile } from "../transfers/api.js";
import { savesBySharing } from "../transfers/save.js";
import { TransferViewer } from "./TransferViewer.js";
import { SaveLink } from "../transfers/SaveLink.js";
import { LoadProblem } from "./LoadProblem.js";

const REFRESH_MS = 30_000;
const REMOVING_REFRESH_MS = 3_000;
const ARMED_MS = 4000;
const COPIED_MS = 2000;
const SHARED = "shared";

const GLYPHS = {
  trash: "M9 3h6l1 2h4v2H4V5h4l1-2Zm-3 6h12l-1 12H7L6 9Zm4 2v8h2v-8h-2Zm4 0v8h2v-8h-2Z",
  pin: "M16 9V4h1a1 1 0 1 0 0-2H7a1 1 0 0 0 0 2h1v5a3 3 0 0 1-3 3v2h6v7l1 1 1-1v-7h6v-2a3 3 0 0 1-3-3Z",
  link: "M3.9 12A3.1 3.1 0 0 1 7 8.9h4V7H7a5 5 0 0 0 0 10h4v-1.9H7A3.1 3.1 0 0 1 3.9 12ZM8 13h8v-2H8v2Zm9-6h-4v1.9h4a3.1 3.1 0 0 1 0 6.2h-4V17h4a5 5 0 0 0 0-10Z",
  check: "M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2Z",
  download: "M11 4h2v9.2l3.3-3.3 1.4 1.4-5.7 5.7-5.7-5.7 1.4-1.4 3.3 3.3V4ZM5 18h14v2H5v-2Z",
};

function Glyph({ d, size = 18 }: { d: string; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" width={size} height={size}>
      <path fill="currentColor" d={d} />
    </svg>
  );
}

/** Where a creation in progress is: its stage, how many steps are done and what it is doing now; or why it failed. */
function Progress({ item }: { item: Publication }) {
  const failed = item.state === "failed";
  const ratio = item.progress ? item.progress.done / item.progress.total : 0;
  return (
    <span className="publication-progress" data-failed={failed} role="status">
      <strong>{failed ? "Falló" : (item.stage ?? "Construyendo")}</strong>
      {!failed && <span className="publication-bar" aria-hidden="true"><span style={{ width: `${Math.round(ratio * 100)}%` }} /></span>}
      {(failed ? item.error : item.activity) && <span className="publication-activity">{failed ? item.error : item.activity}</span>}
    </span>
  );
}

/** A live, shrunken look at a page or an app, or the photo a download link gives; it never takes taps. */
function Preview({ item }: { item: Publication }) {
  const [broken, setBroken] = useState(false);
  if (item.state !== "live") return <Progress item={item} />;
  if (item.kind === "task") return <Glyph d={GLYPHS.download} size={28} />;
  if (item.kind === "file" && item.preview && item.preview !== "audio" && !broken) {
    return <img src={previewUrl(item.id, "thumb")} alt="" loading="lazy" onError={() => setBroken(true)} />;
  }
  if (item.kind === "page" || item.kind === "app") {
    return <iframe className="publication-frame" src={item.url} title={`Vista previa de ${item.title}`} loading="lazy" sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" tabIndex={-1} aria-hidden="true" />;
  }
  if (item.thumbnail && !broken) return <img src={item.thumbnail} alt="" loading="lazy" onError={() => setBroken(true)} />;
  return (
    <span className="publication-file">
      <Glyph d={GLYPHS.download} size={28} />
      <span className="transfer-ext">{item.title.includes(".") ? item.title.split(".").pop()?.toUpperCase().slice(0, 5) : "ARCHIVO"}</span>
    </span>
  );
}

interface TileProps {
  item: Publication;
  now: Date;
  onChange(): void;
  onOpen(): void;
}

function toTransferFile(item: Publication): TransferFile {
  return { id: item.id, origin: "computer", name: item.title, mediaType: item.mediaType ?? "application/octet-stream", size: item.size ?? 0, createdAt: item.createdAt, expiresAt: item.expiresAt ?? item.createdAt, preview: item.preview ?? null };
}

function TileLink({ item, onOpen, children }: { item: Publication; onOpen(): void; children: ReactNode }) {
  if (item.kind === "file" && !item.removing) {
    return (
      <button type="button" className="transfer-tile" aria-label={`Ver ${item.title}`} onClick={onOpen}>
        {children}
      </button>
    );
  }
  if (!item.url) return <div className="transfer-tile">{children}</div>;
  return (
    <a className="transfer-tile" href={item.url} target="_blank" rel="noreferrer" aria-label={`Abrir ${item.title}`}>
      {children}
    </a>
  );
}

function Tile({ item, now, onChange, onOpen }: TileProps) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const kept = item.expiresAt === null;

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), ARMED_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const act = async (action: () => Promise<boolean>) => {
    setBusy(true);
    await action();
    setBusy(false);
    onChange();
  };

  const remove = () => {
    if (!armed) return setArmed(true);
    setArmed(false);
    void act(async () => (item.kind === "file" ? (await deleteTransfer(item.id)) && (!item.vector || (await deleteTransfer(item.vector.id))) : deletePublication(item)));
  };

  const copyShare = async () => {
    const shared = await shareTransfer(item.id);
    if (shared) void navigator.clipboard?.writeText(shared.url).then(() => setCopied(SHARED), () => undefined);
  };

  const copy = (url: string) => void navigator.clipboard?.writeText(url).then(() => setCopied(url), () => undefined);

  return (
    <li className="transfer-item publication-item" data-armed={armed} data-removing={item.removing ?? false}>
      <TileLink item={item} onOpen={onOpen}>
        <span className="transfer-thumb publication-thumb" data-kind={item.kind}>
          {!item.removing && <Preview item={item} />}
          <span className="publication-badge">{KIND_LABELS[item.kind]}</span>
        </span>
        <span className="transfer-name">{item.title}</span>
        <span className="transfer-meta">{publicationMeta(item, now)}</span>
      </TileLink>
      {item.kind === "file" && !item.removing && (
        <ul className="publication-links" aria-label={`Opciones de ${item.title}`}>
          <li>
            <SaveLink url={item.url} name={item.title}>
              {item.vector ? "Descargar PNG" : "Descargar"}
            </SaveLink>
            {item.vector && (
              <SaveLink url={item.vector.url} name={item.vector.title}>
                Descargar SVG
              </SaveLink>
            )}
            <button type="button" className="publication-copy" data-on={copied === SHARED} aria-label={`Copiar un link para compartir ${item.title}`} onClick={() => void copyShare()}>
              <Glyph d={copied === SHARED ? GLYPHS.check : GLYPHS.link} size={16} />
              {copied === SHARED ? "Copiado" : "Copiar link"}
            </button>
          </li>
        </ul>
      )}
      {item.links.length > 0 && (
        <ul className="publication-links" aria-label={`Links de ${item.title}`}>
          {item.links.map((link) => (
            <li key={link.url}>
              <a href={link.url} target="_blank" rel="noreferrer">
                {link.label}
              </a>
              <button type="button" className="publication-copy" data-on={copied === link.url} aria-label={`Copiar el link ${link.label} de ${item.title}`} onClick={() => copy(link.url)}>
                <Glyph d={copied === link.url ? GLYPHS.check : GLYPHS.link} size={16} />
                {copied === link.url ? "Copiado" : "Copiar"}
              </button>
            </li>
          ))}
        </ul>
      )}
      {!item.removing && item.removable && (
        <>
          <button
            type="button"
            className="transfer-tile-delete glass"
            data-armed={armed}
            disabled={busy}
            aria-label={armed ? `Confirmar: borrar para siempre ${item.title}` : `Borrar ${item.title}`}
            onClick={remove}
          >
            {armed ? deleteWarning(item) : <Glyph d={GLYPHS.trash} />}
          </button>
          <div className="publication-tile-actions">
            {item.keepable && (
              <button
                type="button"
                className="publication-tile-button glass"
                data-on={kept}
                aria-pressed={kept}
                disabled={busy}
                aria-label={kept ? `Dejar que venza ${item.title}` : `Mantener ${item.title}`}
                onClick={() => void act(() => keepPublication(item, !kept))}
              >
                <Glyph d={GLYPHS.pin} />
              </button>
            )}
          </div>
        </>
      )}
    </li>
  );
}

interface Props {
  onClose(): void;
  embedded?: boolean;
}

/**
 * Creaciones: what JARVIS has online on the public domain (pages, apps and download links).
 * Pages and apps go away a week after their last change unless the owner keeps them; anything
 * can be deleted for good from here.
 */
export function PublicationsScreen({ onClose, embedded }: Props) {
  const [items, setItems] = useState<Publication[] | "loading" | "failed">("loading");
  const dialog = useRef<HTMLElement>(null);
  useDialogFocus(dialog, !embedded);

  const refresh = useCallback(() => void fetchPublications().then((next) => setItems(next ?? "failed")), []);
  const removing = Array.isArray(items) && items.some((item) => item.removing || item.state === "working");

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, removing ? REMOVING_REFRESH_MS : REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh, removing]);

  useEffect(() => {
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded, onClose]);

  const [opened, setOpened] = useState<string | null>(null);
  const [category, setCategory] = useState<Category>("all");
  const tabs = Array.isArray(items) ? tabsFor(items) : [];
  const active = tabs.some((tab) => tab.id === category) ? category : "all";
  const shown = Array.isArray(items) ? items.filter((item) => active === "all" || categoryOf(item) === active) : [];
  const now = new Date();
  const viewable = shown.filter((item) => item.kind === "file" && !item.removing);
  const viewerItems = viewable.map(toTransferFile);
  const openAt = opened === null ? -1 : viewable.findIndex((item) => item.id === opened);
  return (
    <section
      ref={dialog}
      className={`build publications${embedded ? " build-embedded" : ""}`}
      {...(embedded ? {} : { role: "dialog", "aria-modal": true, tabIndex: -1 })}
      aria-labelledby="publications-title"
    >
      <header className="build-header">
        <div>
          <h2 id="publications-title">Creaciones</h2>
          <p>Todo lo que JARVIS creó para vos: videos, imágenes, PDFs, páginas, apps y proyectos, con sus links. Se borra solo a los 7 días; las páginas y apps se pueden fijar con el pin.</p>
        </div>
        {!embedded && (
          <button type="button" className="build-done" onClick={onClose}>
            Listo
          </button>
        )}
      </header>
      {tabs.length > 2 && (
        <div className="publication-tabs" role="tablist" aria-label="Filtrar creaciones">
          {tabs.map((tab) => (
            <button key={tab.id} type="button" role="tab" aria-selected={active === tab.id} className="publication-tab" onClick={() => setCategory(tab.id)}>
              {tab.label}
              <span>{tab.count}</span>
            </button>
          ))}
        </div>
      )}
      <div className="build-list">
        {items === "loading" && <p className="transfer-message">Cargando…</p>}
        {items === "failed" && <LoadProblem text="No pude traer las creaciones. Revisá la conexión." onRetry={refresh} />}
        {Array.isArray(items) && items.length === 0 && <p className="transfer-message">Todavía no hay creaciones.</p>}
        {Array.isArray(items) && items.length > 0 && (
          <ul className="transfer-grid" aria-label="Creaciones">
            {shown.map((item) => (
              <Tile key={`${item.kind}:${item.id}`} item={item} now={now} onChange={refresh} onOpen={() => setOpened(item.id)} />
            ))}
          </ul>
        )}
      </div>
      {openAt >= 0 && (
        <TransferViewer
          items={viewerItems}
          index={openAt}
          onIndex={(index) => setOpened(viewable[index]?.id ?? null)}
          onClose={() => setOpened(null)}
          sharing={savesBySharing()}
          onShare={async (file) => (await shareTransfer(file.id))?.url ?? null}
          onConvert={async (file, format) => {
            const error = await convertTransfer(file.id, format);
            if (!error) refresh();
            return error;
          }}
          onDelete={async (file) => {
            const done = await deleteTransfer(file.id);
            if (done) {
              setOpened(null);
              refresh();
            }
            return done;
          }}
        />
      )}
    </section>
  );
}
