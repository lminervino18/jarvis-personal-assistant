import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, linkSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Transfer, TransferStore } from "./transfer-store.js";

export interface TransferSink {
  store: TransferStore;
  dir?: string;
}

export interface GeneratedTransferInput {
  sender: string;
  name: string;
  mediaType: string;
  data?: Buffer;
  sourcePath?: string;
  /** Creaciones for a week (the default) or Archivos for a day. */
  creation?: boolean;
}

/** Leaves a generated or edited file in Creaciones (or Archivos when `creation` is false) in its original quality. */
export function saveToTransfers(sink: TransferSink | undefined, input: GeneratedTransferInput, now: Date): Transfer | undefined {
  if (!sink?.dir) return undefined;
  if (!input.data && (!input.sourcePath || !existsSync(input.sourcePath))) return undefined;
  try {
    mkdirSync(sink.dir, { recursive: true });
    const uploadId = randomUUID();
    const target = join(sink.dir, uploadId);
    if (input.data) {
      writeFileSync(target, input.data, { mode: 0o600 });
    } else if (input.sourcePath) {
      try {
        linkSync(input.sourcePath, target);
      } catch {
        copyFileSync(input.sourcePath, target);
      }
    }
    const size = input.data ? input.data.length : statSync(target).size;
    return sink.store.add({ origin: "download", sender: input.sender, name: input.name, mediaType: input.mediaType, size, uploadId, creation: input.creation ?? true }, now);
  } catch {
    return undefined;
  }
}
