import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, linkSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Transfer, TransferStore } from "../transfers/transfer-store.js";
import type { EditStore } from "./edit-store.js";

function fileName(title: string): string {
  const clean = title.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 70);
  return `${clean || "video"}.mp4`;
}

/**
 * The newest finished version in Archivos, in its original quality, to download or send as a
 * link. The same version is added once while it lasts there; the edit keeps its own copy.
 */
export function editInTransfers(edits: EditStore, transfers: { store: TransferStore; dir: string }, editId: string, now: Date): Transfer | undefined {
  const edit = edits.get(editId);
  const ready = edits.latestReady(editId);
  if (!edit || !ready?.result || !existsSync(ready.result.file)) return undefined;
  const kept = edit.transferId && edit.transferVersion === ready.version ? transfers.store.get(edit.transferId, now) : undefined;
  if (kept) return kept;
  const uploadId = randomUUID();
  const path = join(transfers.dir, uploadId);
  try {
    linkSync(ready.result.file, path);
  } catch {
    copyFileSync(ready.result.file, path);
  }
  const transfer = transfers.store.add({ origin: "download", sender: "Editor de video", name: fileName(ready.plan?.title ?? edit.title), mediaType: "video/mp4", size: statSync(path).size, uploadId, creation: true }, now);
  edits.setTransfer(editId, transfer.id, ready.version, now);
  return transfer;
}
