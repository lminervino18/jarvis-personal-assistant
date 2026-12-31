import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CodexConnection, classifyCodexFailure } from "../runtime/codex-runtime.js";
import { codexUsageRoute } from "../runtime/codex-usage-policy.js";

const TIMEOUT_MS = 6 * 60_000;
const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const SHAPES = { square: "square (1:1)", portrait: "vertical (2:3), good for stories and reels", landscape: "horizontal (3:2)" } as const;

export interface ImageFile {
  name: string;
  mediaType: string;
  data: Buffer;
}

export interface CodexImageRequest {
  prompt: string;
  references: ImageFile[];
  format: keyof typeof SHAPES;
}

export type CodexImageFailure = "quota_exceeded" | "auth_failed" | "unavailable" | "refused" | "internal";

/** Why Codex made no image; quota, login and outages let the caller fall back to the API. */
export class CodexImageError extends Error {
  constructor(
    readonly code: CodexImageFailure,
    message: string,
  ) {
    super(message);
  }
}

/** The media type of an image by its first bytes, or undefined when it is not one Codex returns. */
export function imageType(data: Buffer): string | undefined {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data[0] === 0xff && data[1] === 0xd8) return "image/jpeg";
  if (data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return undefined;
}

function instructions(request: CodexImageRequest): string {
  return [
    "Generate exactly one image with your image generation tool. Do not write code, run commands or use any other tool.",
    `Shape: ${SHAPES[request.format]}.`,
    request.references.length > 0 ? `The ${request.references.length} attached image(s) are references: edit or build on them exactly as the request says, keeping the people and things in them recognizable.` : "",
    `Request: ${request.prompt}`,
    "When the image is generated, reply only: ok",
  ].filter(Boolean).join("\n");
}

/** Makes images with gpt-image through Codex on the owner's ChatGPT plan, never with an API key. */
export class CodexImages {
  constructor(
    private readonly binary: string,
    private readonly cwd: string,
  ) {}

  async generate(request: CodexImageRequest): Promise<Buffer> {
    const dir = request.references.length > 0 ? mkdtempSync(join(this.cwd, "image-")) : undefined;
    const connection = new CodexConnection(this.binary, this.cwd, "image", false);
    const watchdog = setTimeout(() => connection.close(), TIMEOUT_MS);
    try {
      const references = request.references.map((file, index) => {
        const extension = EXTENSIONS[file.mediaType];
        if (!extension || !dir) throw new CodexImageError("refused", `«${file.name}» está en un formato que no puedo usar de referencia.`);
        const path = join(dir, `${index}.${extension}`);
        writeFileSync(path, file.data, { mode: 0o600 });
        return { type: "localImage", path };
      });
      await connection.initialize();
      const account = await connection.request("account/read", { refreshToken: false });
      if ((account.account as Record<string, unknown> | undefined)?.type !== "chatgpt") throw new CodexImageError("auth_failed", "Codex no está conectado con la cuenta de ChatGPT.");
      const limits = await connection.request("account/rateLimits/read", { excludeResetCreditDetails: true });
      if (codexUsageRoute(limits) === "unavailable") throw new CodexImageError("quota_exceeded", "Se terminó la cuota de ChatGPT Plus por ahora.");
      const thread = await connection.request("thread/start", { cwd: this.cwd, approvalPolicy: "never", sandbox: "read-only", serviceName: "jarvis_personal_assistant" });
      const threadId = String((thread.thread as Record<string, unknown> | undefined)?.id ?? "");
      if (!threadId) throw new CodexImageError("internal", "Codex no abrió la conversación.");
      await connection.request("turn/start", { threadId, input: [{ type: "text", text: instructions(request) }, ...references], approvalPolicy: "never", sandboxPolicy: { type: "readOnly" } });
      return await this.awaitImage(connection, threadId);
    } catch (error) {
      if (error instanceof CodexImageError) throw error;
      const code = classifyCodexFailure(error);
      throw new CodexImageError(code === "internal" ? "unavailable" : code, "Codex no respondió.");
    } finally {
      clearTimeout(watchdog);
      connection.close();
      await connection.waitClosed();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  }

  private async awaitImage(connection: CodexConnection, threadId: string): Promise<Buffer> {
    let image: Buffer | undefined;
    for (;;) {
      const message = await connection.next();
      if (message.method === "connection/closed") throw new CodexImageError("unavailable", "Codex tardó demasiado o se cortó.");
      if (message.params?.threadId !== threadId) continue;
      const item = message.params.item as Record<string, unknown> | undefined;
      if (message.method === "item/completed" && item?.type === "imageGeneration") {
        if ((item.failure as Record<string, unknown> | null | undefined)?.type === "usageLimitExceeded") throw new CodexImageError("quota_exceeded", "Se terminó la cuota de imágenes de ChatGPT Plus por ahora.");
        image = await this.bytes(connection, item);
      }
      if (message.method === "turn/completed") {
        if (image) return image;
        const turn = message.params.turn as Record<string, unknown> | undefined;
        if (turn?.status !== "completed") {
          const code = classifyCodexFailure(turn?.error);
          throw new CodexImageError(code === "internal" ? "refused" : code, code === "quota_exceeded" ? "Se terminó la cuota de ChatGPT Plus por ahora." : "Codex no pudo generar la imagen.");
        }
        throw new CodexImageError("refused", "ChatGPT no generó ninguna imagen (puede haberla rechazado por su política de contenido).");
      }
    }
  }

  private async bytes(connection: CodexConnection, item: Record<string, unknown>): Promise<Buffer | undefined> {
    if (typeof item.result === "string" && item.result.length > 0) return Buffer.from(item.result.replace(/^data:[^,]*,/, ""), "base64");
    if (typeof item.savedPath !== "string") return undefined;
    const file = await connection.request("fs/readFile", { path: item.savedPath });
    return typeof file.dataBase64 === "string" ? Buffer.from(file.dataBase64, "base64") : undefined;
  }
}
