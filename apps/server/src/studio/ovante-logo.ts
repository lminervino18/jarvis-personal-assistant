import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import type { AttachmentStore } from "../attachments/attachment-store.js";
import { OVANTE_LOGO_FILE, OVANTE_LOGO_NAME, ovanteLogoSvg } from "./ovante-brand.js";

/** Saves Ovante's logo (cream, on transparent) as an attachment once, so the studio can draw it in any video. */
export function ensureOvanteLogo(studioDir: string, attachments: AttachmentStore, now: Date): string | undefined {
  const file = join(studioDir, OVANTE_LOGO_FILE);
  const kept = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  if (kept && attachments.get(kept)) return kept;
  const png = new Resvg(ovanteLogoSvg("#EFE7DB")).render().asPng();
  const saved = attachments.save({ name: OVANTE_LOGO_NAME, mediaType: "image/png", data: Buffer.from(png) }, now);
  if (!saved) return undefined;
  mkdirSync(studioDir, { recursive: true });
  writeFileSync(file, saved.id);
  return saved.id;
}
