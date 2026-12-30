import { useCallback, useEffect, useRef, useState } from "react";
import { galleryUrl, type TransferFile } from "./api.js";

/**
 * Whether this device keeps files through the share sheet: on an iPhone (and most phones) a plain
 * download from an installed web app goes nowhere, while sharing the file offers «Guardar video» and «Guardar en Archivos».
 */
export function savesBySharing(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.canShare !== "function") return false;
  if (!window.matchMedia?.("(pointer: coarse)").matches) return false;
  try {
    return navigator.canShare({ files: [new File([""], "prueba.jpg", { type: "image/jpeg" })] });
  } catch {
    return false;
  }
}

/**
 * Above this size a phone does not bring the file into the page: a 575 MB match made iOS kill
 * the app for memory (2026-11-27). Safari downloads it instead, straight to Archivos.
 */
export const LARGE_FILE_BYTES = 150 * 1024 * 1024;

export function isLarge(item: Pick<TransferFile, "size">): boolean {
  return item.size > LARGE_FILE_BYTES;
}

function headerName(response: Response): string | undefined {
  const disposition = response.headers.get("content-disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  if (encoded) return decodeURIComponent(encoded);
  return /filename="?([^";]+)"?/i.exec(disposition)?.[1];
}

/** Brings a Archivos file into the page as the phone gallery takes it (the original when it already fits), reporting how much arrived. */
export async function fetchFile(item: Pick<TransferFile, "id" | "name" | "mediaType">, onProgress: (fraction: number) => void): Promise<File> {
  const response = await fetch(galleryUrl(item.id), { credentials: "same-origin" });
  if (!response.ok || !response.body) throw new Error("download failed");
  const total = Number(response.headers.get("content-length")) || 0;
  let received = 0;
  const counted = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (total) onProgress(Math.min(1, received / total));
        controller.enqueue(chunk);
      },
    }),
  );
  const blob = await new Response(counted).blob();
  const type = response.headers.get("content-type")?.split(";")[0] ?? "";
  return new File([blob], headerName(response) ?? item.name, { type: type && type !== "application/octet-stream" ? type : item.mediaType || "application/octet-stream" });
}

export type SaveState = { phase: "idle" } | { phase: "preparing"; progress: number } | { phase: "ready" } | { phase: "saved" } | { phase: "failed" };

/**
 * Saving a Archivos file on a phone: the first tap brings the original into the page and opens
 * the share sheet; when the download took too long for the browser to allow it, the next tap opens it right away.
 */
export function useSaveToDevice(item: Pick<TransferFile, "id" | "name" | "mediaType">) {
  const [state, setState] = useState<SaveState>({ phase: "idle" });
  const file = useRef<File | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      file.current = null;
    };
  }, []);

  const share = useCallback(async (ready: File) => {
    try {
      await navigator.share({ files: [ready] });
      if (alive.current) setState({ phase: "saved" });
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      if (alive.current) setState(name === "AbortError" || name === "NotAllowedError" ? { phase: "ready" } : { phase: "failed" });
    }
  }, []);

  const save = useCallback(async () => {
    if (file.current) return share(file.current);
    if (state.phase === "preparing") return;
    setState({ phase: "preparing", progress: 0 });
    try {
      file.current = await fetchFile(item, (progress) => alive.current && setState({ phase: "preparing", progress }));
    } catch {
      if (alive.current) setState({ phase: "failed" });
      return;
    }
    if (alive.current) await share(file.current);
  }, [item, share, state.phase]);

  return { state, save };
}

/** What one share sheet takes at once: more than this in memory and iOS restarts the app. */
export const BATCH_BYTES = 300 * 1024 * 1024;

/**
 * Splits the picked files into rounds the phone can hold, in the order they are listed. Photos
 * and videos of any number go through; a single file over the limit is left out (it goes one by one, through Safari).
 */
export function planBatches<T extends Pick<TransferFile, "size">>(items: readonly T[], maxBytes = BATCH_BYTES): { batches: T[][]; skipped: T[] } {
  const batches: T[][] = [];
  const skipped: T[] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const item of items) {
    if (isLarge(item) || item.size > maxBytes) {
      skipped.push(item);
      continue;
    }
    if (current.length > 0 && bytes + item.size > maxBytes) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(item);
    bytes += item.size;
  }
  if (current.length > 0) batches.push(current);
  return { batches, skipped };
}

/** The share sheet needs a fresh tap: a download that took longer than this waits for one. */
const FRESH_TAP_MS = 1500;

export type SaveManyState =
  | { phase: "idle" }
  | { phase: "preparing"; done: number; total: number; round: number; rounds: number }
  | { phase: "ready"; count: number; round: number; rounds: number }
  | { phase: "next"; round: number; rounds: number }
  | { phase: "saved"; skipped: number }
  | { phase: "failed"; message: string };

/**
 * Saving several Archivos files on a phone at once, like WhatsApp: it brings them into the page and
 * opens a single share sheet with all of them («Guardar 30 imágenes»). Big selections go in rounds.
 */
export function useSaveMany() {
  const [state, setState] = useState<SaveManyState>({ phase: "idle" });
  const plan = useRef<{ batches: TransferFile[][]; skipped: number; round: number } | null>(null);
  const ready = useRef<File[] | null>(null);
  const alive = useRef(true);
  const busy = useRef(false);
  /** Grows on every reset, so a download that was started before it never touches what came after. */
  const generation = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      ready.current = null;
    };
  }, []);

  const reset = useCallback(() => {
    generation.current += 1;
    plan.current = null;
    ready.current = null;
    busy.current = false;
    setState({ phase: "idle" });
  }, []);

  const share = useCallback(async () => {
    const files = ready.current;
    const current = plan.current;
    if (!files || !current) return;
    const rounds = current.batches.length;
    if (typeof navigator.canShare === "function" && !navigator.canShare({ files })) {
      ready.current = null;
      if (alive.current) setState({ phase: "failed", message: "Este teléfono no deja guardar estos archivos juntos. Bajalos en un ZIP." });
      busy.current = false;
      return;
    }
    const mine = generation.current;
    try {
      await navigator.share({ files });
    } catch (error) {
      if (mine !== generation.current) return;
      const name = error instanceof DOMException ? error.name : "";
      if (name === "AbortError" || name === "NotAllowedError") {
        if (alive.current) setState({ phase: "ready", count: files.length, round: current.round + 1, rounds });
      } else if (alive.current) {
        setState({ phase: "failed", message: "No pude abrir el menú para guardar. Probá de nuevo." });
        busy.current = false;
      }
      return;
    }
    if (mine !== generation.current) return;
    ready.current = null;
    current.round += 1;
    busy.current = false;
    if (!alive.current) return;
    setState(current.round < rounds ? { phase: "next", round: current.round + 1, rounds } : { phase: "saved", skipped: current.skipped });
  }, []);

  const prepare = useCallback(
    async (round: number) => {
      const current = plan.current;
      const batch = current?.batches[round];
      if (!current || !batch) return;
      const started = performance.now();
      const mine = generation.current;
      const files: File[] = [];
      try {
        for (const item of batch) {
          if (!alive.current || mine !== generation.current) return;
          setState({ phase: "preparing", done: files.length, total: batch.length, round: round + 1, rounds: current.batches.length });
          files.push(await fetchFile(item, () => undefined));
        }
      } catch {
        if (mine !== generation.current) return;
        if (alive.current) setState({ phase: "failed", message: "No pude traer todos los archivos. Probá de nuevo." });
        busy.current = false;
        return;
      }
      if (mine !== generation.current) return;
      ready.current = files;
      if (performance.now() - started < FRESH_TAP_MS) return share();
      if (alive.current) setState({ phase: "ready", count: files.length, round: round + 1, rounds: current.batches.length });
    },
    [share],
  );

  /** One tap per step: starts, opens the sheet once the files are ready, or goes on with the next round. */
  const save = useCallback(
    async (items: readonly TransferFile[]) => {
      if (ready.current) return share();
      if (busy.current) return;
      busy.current = true;
      if (!plan.current) {
        const { batches, skipped } = planBatches(items);
        if (batches.length === 0) {
          busy.current = false;
          setState({ phase: "failed", message: "Estos archivos son muy pesados para guardarlos juntos. Bajalos de a uno." });
          return;
        }
        plan.current = { batches, skipped: skipped.length, round: 0 };
      }
      await prepare(plan.current.round);
    },
    [prepare, share],
  );

  return { state, save, reset };
}

/**
 * Saves a file from a link of this server without leaving the page: on a phone it opens the share
 * sheet (Guardar imagen, Guardar en Archivos), elsewhere it downloads it. Resolves false when it failed.
 */
export async function saveFromUrl(url: string, wanted: string, mediaType?: string): Promise<boolean> {
  try {
    const response = await fetch(url, { credentials: "same-origin" });
    if (!response.ok) return false;
    const blob = await response.blob();
    const type = mediaType ?? (blob.type || "application/octet-stream");
    const name = /\.[A-Za-z0-9]{2,5}$/.test(wanted) ? wanted : (headerName(response) ?? wanted);
    if (savesBySharing()) {
      try {
        await navigator.share({ files: [new File([blob], name, { type })] });
        return true;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return true;
      }
    }
    const href = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = href;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
    return true;
  } catch {
    return false;
  }
}
