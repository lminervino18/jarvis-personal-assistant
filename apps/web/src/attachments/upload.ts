import type { Card } from "@jarvis/contracts";

export type AttachmentCard = Extract<Card, { kind: "attachment" }>;
export type ChatUpload = { ok: true; card: AttachmentCard } | { ok: false; message: string; cancelled?: true };

/** How the composer follows one upload: how much went up, and a signal that cancels it when the owner removes it. */
export interface UploadControl {
  onProgress?(fraction: number): void;
  signal?: AbortSignal;
}

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_SIDE = 1600;
const SHRINK_ABOVE_BYTES = 1.5 * 1024 * 1024;
const JPEG_QUALITY = 0.85;
const SHRINKABLE = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);

function uploadMessage(status: number): string {
  if (status === 401) return "La sesión venció. Volvé a entrar.";
  if (status === 413) return "Pesa más de 64 MB: usá «Subir a Archivos» en el menú de adjuntar, que lo sube por partes.";
  return "No pude subir el archivo.";
}

function jpegName(name: string): string {
  return `${name.replace(/\.[^.]+$/, "") || "foto"}.jpg`;
}

/**
 * Phone photos are large: an image wider than 1600 px or heavier than 1.5 MB is redrawn as a
 * JPEG, which uploads faster and costs the model fewer tokens. Anything else goes as is.
 */
export async function shrinkImage(file: File): Promise<File> {
  if (!SHRINKABLE.has(file.type) || typeof createImageBitmap !== "function") return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size <= SHRINK_ABOVE_BYTES && file.type !== "image/heic" && file.type !== "image/heif") return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    return blob ? new File([blob], jpegName(file.name), { type: "image/jpeg" }) : file;
  } catch {
    return file;
  }
}

function post(url: string, file: File, control: UploadControl): Promise<{ status: number; body: string } | "cancelled" | "offline"> {
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    request.open("POST", url);
    request.withCredentials = true;
    request.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    request.upload.onprogress = (event) => event.lengthComputable && control.onProgress?.(event.loaded / event.total);
    request.onload = () => resolve({ status: request.status, body: request.responseText });
    request.onerror = () => resolve("offline");
    request.onabort = () => resolve("cancelled");
    control.signal?.addEventListener("abort", () => request.abort(), { once: true });
    if (control.signal?.aborted) return resolve("cancelled");
    request.send(file);
  });
}

/** Uploads a file the owner attaches in the chat and returns the card that shows it; it reports progress and stops when cancelled. */
export async function uploadChatAttachment(original: File, control: UploadControl = {}): Promise<ChatUpload> {
  if (original.size === 0) return { ok: false, message: "El archivo está vacío." };
  const file = await shrinkImage(original);
  if (file.size > MAX_BYTES) return { ok: false, message: uploadMessage(413) };
  const answer = await post(`/api/attachments?name=${encodeURIComponent(file.name)}`, file, control);
  if (answer === "cancelled") return { ok: false, message: "Cancelado.", cancelled: true };
  if (answer === "offline") return { ok: false, message: "No hay conexión con el servidor." };
  if (answer.status < 200 || answer.status >= 300) return { ok: false, message: uploadMessage(answer.status) };
  try {
    const body = JSON.parse(answer.body) as { id: string; name: string; mediaType: string; size: number };
    return { ok: true, card: { kind: "attachment", attachmentId: body.id, name: body.name, mediaType: body.mediaType, size: body.size } };
  } catch {
    return { ok: false, message: "No pude subir el archivo." };
  }
}

/** The files a paste carries, from the clipboard's file list or its file items; a plain text paste carries none. */
export function pastedFiles(data: Pick<DataTransfer, "files" | "items"> | null): File[] {
  if (!data) return [];
  if (data.files.length > 0) return [...data.files];
  return [...data.items].flatMap((item) => (item.kind === "file" ? (item.getAsFile() ?? []) : []));
}

/** Two attachments with the same name, size and type are the same file pasted or dropped twice. */
export function fileSignature(file: Pick<File, "name" | "size" | "type">): string {
  return `${file.name}\u0000${file.size}\u0000${file.type}`;
}
