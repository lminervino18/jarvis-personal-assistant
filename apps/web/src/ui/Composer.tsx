import { haptic } from "../haptics.js";
import { useEffect, useRef, useState, type ChangeEvent, type ClipboardEvent as ReactClipboardEvent, type CSSProperties, type FormEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { fileSignature, pastedFiles, type AttachmentCard, type ChatUpload, type UploadControl } from "../attachments/upload.js";
import type { SessionSnapshot } from "../conversation/session.js";
import { fetchTransfers, formatSize, previewUrl, type TransferFile } from "../transfers/api.js";
import { appendDictation } from "./dictation.js";
import { DictationBar, HoldBar } from "./DictationBar.js";
import { WaveIcon } from "./icons.js";

interface Props {
  online: boolean;
  busy: boolean;
  dictation: SessionSnapshot["dictation"];
  dictated: SessionSnapshot["dictated"];
  /** What was understood so far of the dictation in progress. */
  dictationPartial?: string;
  levels: () => { input: number };
  onSend(text: string, attachments: AttachmentCard[]): boolean;
  onDictate(): void | Promise<void>;
  onDictationStop(send: boolean): void;
  onDictationCancel(): void;
  onStop(): void;
  /** Starts a call; shown next to the microphone while the field is empty, like ChatGPT's voice mode. */
  onCall?(): void;
  onAttach?(file: File, control?: UploadControl): Promise<ChatUpload>;
  /** Picks a file already in Archivos as a chat or Construir attachment. */
  onPickTransfer?(id: string): Promise<ChatUpload>;
  placeholder?: string;
  /** False while another screen covers this composer, so a dictation started there is not written here too. */
  active?: boolean;
  /** The owner started writing. */
  onFocus?(): void;
  /** Files chosen to save in Archivos in their original quality, never compressed. */
  onTransfer?(files: File[]): void;
  /** Scans paper with the iPhone app's document camera; null when the owner closed it without scanning. */
  onScan?(): Promise<File | null>;
}

const MAX_FIELD_PX = 140;
/** Finger travel up to lock the recording and left to cancel it, and the longest press still taken as a tap. */
const LOCK_PX = 72;
const CANCEL_PX = 90;
const TAP_MS = 350;

type Hold = "none" | "holding" | "locked";
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const MAX_ATTACHMENTS = 4;

interface Pending {
  key: string;
  name: string;
  preview?: string;
  card?: AttachmentCard;
  signature?: string;
  /** From 0 to 1 while it uploads. */
  progress?: number;
  /** Why the upload failed; the owner can retry or remove it. */
  failed?: string;
}

function revoke(items: readonly Pending[]): void {
  for (const item of items) if (item.preview?.startsWith("blob:")) URL.revokeObjectURL(item.preview);
}

export function Composer(props: Props) {
  const { online, busy, dictation, dictated, dictationPartial = "", levels, onSend, onDictate, onDictationStop, onDictationCancel, onStop, onCall, onAttach, onPickTransfer, onFocus, onTransfer, onScan, placeholder = "Mensaje", active = true } = props;
  const [menu, setMenu] = useState(false);
  const [menuTransfers, setMenuTransfers] = useState<TransferFile[] | "loading" | "failed" | null>(null);
  const hasMenu = Boolean(onTransfer || onPickTransfer || onScan);
  const menuBox = useRef<HTMLDivElement>(null);
  const transferPicker = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Pending[]>([]);
  const uploading = attachments.some((item) => !item.card && !item.failed);
  const failedUpload = attachments.some((item) => item.failed);
  const uploads = useRef(new Map<string, { file: File; abort: AbortController }>());
  const [hint, setHint] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const appliedDictation = useRef(dictated?.id ?? 0);
  const [hold, setHold] = useState<Hold>("none");
  const [lift, setLift] = useState(0);
  const [slide, setSlide] = useState(0);
  const holdState = useRef<Hold>("none");
  const stopGesture = useRef<(() => void) | null>(null);
  const handlers = useRef({ onDictate, onDictationStop, onDictationCancel });
  handlers.current = { onDictate, onDictationStop, onDictationCancel };
  const dictationNow = useRef(dictation);
  dictationNow.current = dictation;

  const setHolding = (next: Hold) => {
    holdState.current = next;
    setHold(next);
  };

  useEffect(() => {
    if (dictation === "transcribing" && holdState.current === "locked") setHolding("none");
  }, [dictation]);

  useEffect(() => () => stopGesture.current?.(), []);

  /**
   * Press and hold the mic to talk, like WhatsApp: slide up to lock it and speak as long as you want,
   * slide left to cancel, or let go to write what was said. A short tap locks it right away.
   */
  const startHold = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!online || event.button !== 0) return;
    if (holdState.current !== "none") {
      if (stopGesture.current || dictationNow.current !== "idle") return;
      setHolding("none");
    }
    event.preventDefault();
    const origin = { x: event.clientX, y: event.clientY, at: performance.now() };
    haptic();
    void Promise.resolve(handlers.current.onDictate()).then(() =>
      setTimeout(() => {
        if (dictationNow.current !== "idle" || holdState.current === "none") return;
        stopGesture.current?.();
        setHolding("none");
      }, 60),
    );
    setHolding("holding");
    setLift(0);
    setSlide(0);
    const move = (moved: PointerEvent) => {
      if (holdState.current !== "holding") return;
      const up = origin.y - moved.clientY;
      const left = origin.x - moved.clientX;
      setLift(clamp(up / LOCK_PX));
      setSlide(clamp(left / CANCEL_PX));
      if (up >= LOCK_PX) {
        setHolding("locked");
        haptic("lock");
      } else if (left >= CANCEL_PX) {
        setHolding("none");
        haptic("cancel");
        handlers.current.onDictationCancel();
      }
    };
    const interrupted = () => {
      stopGesture.current?.();
      if (holdState.current !== "holding") return;
      setHolding("none");
      haptic("cancel");
      handlers.current.onDictationCancel();
    };
    const release = () => {
      stopGesture.current?.();
      if (holdState.current !== "holding") return;
      if (performance.now() - origin.at < TAP_MS) {
        setHolding("locked");
        return;
      }
      setHolding("none");
      haptic();
      handlers.current.onDictationStop(false);
    };
    stopGesture.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", interrupted);
      stopGesture.current = null;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", interrupted);
  };

  useEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_FIELD_PX)}px`;
  }, [text]);

  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(null), 3500);
    return () => clearTimeout(timer);
  }, [hint]);

  const ready = attachments.flatMap((item) => item.card ?? []);

  const send = (value: string): boolean => {
    if ((!value.trim() && ready.length === 0) || uploading) return false;
    if (failedUpload) {
      setHint("Un adjunto no se subió: reintentalo o quitalo antes de mandar.");
      return false;
    }
    if (!onSend(value, ready)) return false;
    setText("");
    revoke(attachments);
    setAttachments([]);
    return true;
  };

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    send(text);
  };

  useEffect(() => {
    if (!dictated || dictated.id === appliedDictation.current) return;
    appliedDictation.current = dictated.id;
    if (!active) return;
    const next = appendDictation(text, dictated.text);
    if (!dictated.send || !send(next)) setText(next);
  }, [dictated]);

  const remove = (key: string) => {
    uploads.current.get(key)?.abort.abort();
    uploads.current.delete(key);
    setAttachments((current) => {
      revoke(current.filter((item) => item.key === key));
      return current.filter((item) => item.key !== key);
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  const onFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    return addFiles(files);
  };

  const patch = (key: string, change: Partial<Pending>) =>
    setAttachments((current) => current.map((item) => (item.key === key ? { ...item, ...change } : item)));

  const upload = async (key: string) => {
    const entry = uploads.current.get(key);
    if (!onAttach || !entry) return;
    patch(key, { progress: 0, failed: undefined });
    const outcome = await onAttach(entry.file, { signal: entry.abort.signal, onProgress: (progress) => patch(key, { progress }) });
    if (outcome.ok) {
      uploads.current.delete(key);
      patch(key, { card: outcome.card, progress: 1 });
    } else if (!outcome.cancelled) patch(key, { failed: outcome.message });
  };

  const retry = (key: string) => {
    const entry = uploads.current.get(key);
    if (!entry) return;
    uploads.current.set(key, { file: entry.file, abort: new AbortController() });
    void upload(key);
  };

  /** Files picked, dropped or pasted: shown with their preview, progress and a remove button, uploaded meanwhile, never twice. */
  const addFiles = async (all: File[]) => {
    const known = new Set(attachments.map((item) => item.signature));
    const fresh = all.filter((file) => {
      const signature = fileSignature(file);
      if (known.has(signature)) return false;
      known.add(signature);
      return true;
    });
    const files = fresh.slice(0, MAX_ATTACHMENTS - attachments.length);
    if (fresh.length > files.length) setHint(`Van hasta ${MAX_ATTACHMENTS} adjuntos por mensaje.`);
    if (!onAttach || files.length === 0) return;
    const added = files.map((file) => ({
      key: crypto.randomUUID(),
      name: file.name,
      signature: fileSignature(file),
      ...(file.type.startsWith("image/") ? { preview: URL.createObjectURL(file) } : {}),
    }));
    added.forEach((item, index) => uploads.current.set(item.key, { file: files[index] as File, abort: new AbortController() }));
    setAttachments((current) => [...current, ...added]);
    await Promise.all(added.map((item) => upload(item.key)));
  };

  const onPaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const files = pastedFiles(event.clipboardData);
    if (files.length === 0 || !onAttach) return;
    if (!event.clipboardData.types.includes("text/plain")) event.preventDefault();
    void addFiles(files);
  };

  const addRef = useRef(addFiles);
  addRef.current = addFiles;
  const [dropping, setDropping] = useState(false);

  useEffect(() => {
    if (!onAttach || !active) return;
    let depth = 0;
    const hasFiles = (event: DragEvent) => [...(event.dataTransfer?.types ?? [])].includes("Files");
    const enter = (event: DragEvent) => {
      if (!hasFiles(event) || event.defaultPrevented) return;
      depth += 1;
      setDropping(true);
    };
    const over = (event: DragEvent) => {
      if (hasFiles(event) && !event.defaultPrevented) event.preventDefault();
    };
    const leave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDropping(false);
    };
    const drop = (event: DragEvent) => {
      depth = 0;
      setDropping(false);
      if (event.defaultPrevented || !hasFiles(event)) return;
      event.preventDefault();
      void addRef.current([...(event.dataTransfer?.files ?? [])]);
    };
    document.addEventListener("dragenter", enter);
    document.addEventListener("dragover", over);
    document.addEventListener("dragleave", leave);
    document.addEventListener("drop", drop);
    return () => {
      document.removeEventListener("dragenter", enter);
      document.removeEventListener("dragover", over);
      document.removeEventListener("dragleave", leave);
      document.removeEventListener("drop", drop);
    };
  }, [onAttach, active]);

  useEffect(() => {
    if (!menu) return;
    menuBox.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    const outside = (event: PointerEvent) => !menuBox.current?.contains(event.target as Node) && setMenu(false);
    const escape = (event: globalThis.KeyboardEvent) => event.key === "Escape" && setMenu(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);

  const choose = (action: () => void) => {
    setMenu(false);
    setMenuTransfers(null);
    action();
  };

  const scan = async () => {
    if (!onScan) return;
    const file = await onScan().catch(() => undefined);
    if (file === undefined) setHint("No pude escanear el papel. Probá de nuevo.");
    else if (file) await addFiles([file]);
  };

  const openTransfers = () => {
    setMenuTransfers("loading");
    void fetchTransfers().then((state) => setMenuTransfers(state ? state.items : "failed"));
  };

  const pickTransfer = async (file: TransferFile) => {
    if (!onPickTransfer || attachments.length >= MAX_ATTACHMENTS) return;
    setMenu(false);
    setMenuTransfers(null);
    const key = crypto.randomUUID();
    setAttachments((current) => [...current, { key, name: file.name, ...(file.preview === "image" ? { preview: previewUrl(file.id, "thumb") } : {}) }]);
    const outcome = await onPickTransfer(file.id);
    if (outcome.ok) {
      setAttachments((current) => current.map((item) => (item.key === key ? { ...item, card: outcome.card } : item)));
      return;
    }
    setHint(outcome.message);
    setAttachments((current) => current.filter((item) => item.key !== key));
  };

  const onTransferFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    if (files.length > 0) onTransfer?.(files);
  };

  const hasText = text.trim().length > 0 || ready.length > 0;

  if (hold !== "holding" && (hold === "locked" || dictation !== "idle")) {
    return (
      <form className="composer" onSubmit={(event) => event.preventDefault()}>
        {dictationPartial && (
          <p className="dictation-live" aria-live="polite">
            {dictationPartial}
          </p>
        )}
        <DictationBar
          state={dictation === "idle" ? "recording" : dictation}
          levels={levels}
          locked={hold === "locked"}
          onStop={(send) => {
            haptic();
            setHolding("none");
            onDictationStop(send);
          }}
          onCancel={() => {
            setHolding("none");
            onDictationCancel();
          }}
        />
      </form>
    );
  }

  return (
    <form className={hold === "holding" ? "composer holding-now" : "composer"} onSubmit={submit}>
      {hold === "holding" && (
        <div className="hold-layer">
          {dictationPartial && (
            <p className="dictation-live" aria-live="polite">
              {dictationPartial}
            </p>
          )}
          <HoldBar levels={levels} lift={lift} slide={slide} />
        </div>
      )}
      {dropping &&
        createPortal(
          <div className="drop-overlay" aria-hidden="true">
            <p>Soltá los archivos para adjuntarlos</p>
          </div>,
          document.body,
        )}
      {attachments.length > 0 && (
        <ul className="composer-attachments" aria-label="Adjuntos">
          {attachments.map((item) => (
            <li
              key={item.key}
              className="composer-attachment glass"
              data-uploading={!item.card && !item.failed}
              data-failed={Boolean(item.failed)}
              title={item.failed ?? item.name}
              style={{ "--progress": `${Math.round((item.progress ?? 0) * 100)}%` } as CSSProperties}
            >
              {item.preview ? <img src={item.preview} alt="" /> : <span className="composer-file">{item.name.split(".").pop()?.toUpperCase().slice(0, 4) ?? "DOC"}</span>}
              <span className="sr-only" aria-live="polite">
                {item.card ? item.name : item.failed ? `${item.name}: ${item.failed}` : `Subiendo ${item.name}, ${Math.round((item.progress ?? 0) * 100)} %`}
              </span>
              {item.failed && (
                <button type="button" className="composer-retry" aria-label={`Reintentar ${item.name}`} onClick={() => retry(item.key)}>
                  Reintentar
                </button>
              )}
              <button type="button" aria-label={`Quitar ${item.name}`} onClick={() => remove(item.key)}>
                <svg viewBox="0 0 24 24" aria-hidden="true" width="14" height="14">
                  <path fill="currentColor" d="m6.4 5 5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4 6.4 5Z" />
                </svg>
              </button>
            </li>
          ))}
        </ul>
      )}
      {hint && (
        <p className="composer-hint glass" role="status">
          {hint}
        </p>
      )}
      {onAttach && <input ref={picker} type="file" multiple hidden onChange={(event) => void onFiles(event)} />}
      {onTransfer && <input ref={transferPicker} type="file" multiple hidden onChange={onTransferFiles} />}
      {(onAttach || onTransfer || onPickTransfer) && (
        <div className="attach" ref={menuBox}>
          <button
            type="button"
            className="glass-button glass"
            aria-label={hasMenu ? "Adjuntar o usar Archivos" : "Adjuntar foto o archivo"}
            aria-haspopup={hasMenu ? "menu" : undefined}
            aria-expanded={hasMenu ? menu : undefined}
            disabled={!online || (!hasMenu && attachments.length >= MAX_ATTACHMENTS)}
            onClick={() => {
              if (!hasMenu) return picker.current?.click();
              setMenuTransfers(null);
              setMenu((open) => !open);
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" width="22" height="22">
              <path fill="currentColor" d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z" />
            </svg>
          </button>
          {menu && (
            <div className="attach-menu glass" role="menu" aria-label="Adjuntar o usar Archivos">
              {menuTransfers === null ? (
                <>
                  {onAttach && (
                    <button type="button" role="menuitem" disabled={attachments.length >= MAX_ATTACHMENTS} onClick={() => choose(() => picker.current?.click())}>
                      <strong>Foto o archivo</strong>
                      <small>Desde este dispositivo</small>
                    </button>
                  )}
                  {onScan && onAttach && (
                    <button type="button" role="menuitem" disabled={attachments.length >= MAX_ATTACHMENTS} onClick={() => choose(() => void scan())}>
                      <strong>Escanear papel</strong>
                      <small>Queda como PDF, con el texto leído en el iPhone</small>
                    </button>
                  )}
                  {onPickTransfer && (
                    <button type="button" role="menuitem" disabled={attachments.length >= MAX_ATTACHMENTS} onClick={openTransfers}>
                      <strong>Elegir de Archivos</strong>
                      <small>Lo que subiste o generó Jarvis</small>
                    </button>
                  )}
                  {onTransfer && (
                    <button type="button" role="menuitem" onClick={() => choose(() => transferPicker.current?.click())}>
                      <strong>Subir a Archivos</strong>
                      <small>Sin comprimir, queda 24 h para usar o bajar</small>
                    </button>
                  )}
                </>
              ) : (
                <div className="attach-menu-transfers">
                  <button type="button" className="attach-menu-back" onClick={() => setMenuTransfers(null)}>
                    ← En Archivos
                  </button>
                  {menuTransfers === "loading" && <p className="attach-menu-empty">Cargando…</p>}
                  {menuTransfers === "failed" && <p className="attach-menu-empty">No pude traer Archivos.</p>}
                  {Array.isArray(menuTransfers) && menuTransfers.length === 0 && <p className="attach-menu-empty">Todavía no hay archivos ahí.</p>}
                  {Array.isArray(menuTransfers) && menuTransfers.length > 0 && (
                    <div className="attach-menu-list">
                      {menuTransfers.map((file) => (
                        <button key={file.id} type="button" role="menuitem" onClick={() => void pickTransfer(file)}>
                          <strong>{file.name}</strong>
                          <small>{formatSize(file.size)}</small>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <div className="field glass">
        <label className="sr-only" htmlFor="message">
          Mensaje
        </label>
        <textarea
          id="message"
          ref={field}
          rows={1}
          value={text}
          placeholder={placeholder}
          enterKeyHint="send"
          autoComplete="off"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onFocus={onFocus}
        />
        <button
          type="button"
          className="field-button mic"
          aria-label="Dictar: mantené apretado y hablá, o tocá para dejarlo grabando"
          disabled={!online}
          onPointerDown={startHold}
          onContextMenu={(event) => event.preventDefault()}
          onClick={(event) => {
            if (event.detail !== 0) return;
            haptic();
            setHolding("locked");
            onDictate();
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20">
            <path fill="currentColor" d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V22h2v-3.08A7 7 0 0 0 19 12h-2Z" />
          </svg>
        </button>
      </div>
      {busy && !hasText ? (
        <button type="button" className="round-button stop" onClick={onStop} aria-label="Detener">
          <svg viewBox="0 0 24 24" aria-hidden="true" width="16" height="16">
            <rect x="5" y="5" width="14" height="14" rx="3" fill="currentColor" />
          </svg>
        </button>
      ) : hasText ? (
        <button type="submit" className="round-button" aria-label="Enviar" disabled={!online || uploading}>
          <svg viewBox="0 0 24 24" aria-hidden="true" width="22" height="22">
            <path fill="currentColor" d="M11 20V7.83l-5.59 5.59L4 12l8-8 8 8-1.41 1.41L13 7.83V20h-2Z" />
          </svg>
        </button>
      ) : onCall ? (
        <button type="button" className="round-button voice" aria-label="Llamar a Jarvis" disabled={!online} onClick={onCall}>
          <WaveIcon size={22} />
        </button>
      ) : null}
    </form>
  );
}
