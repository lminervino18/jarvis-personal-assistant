import { expressiveSettings } from "../videos/narrator.js";
import { speechText, type PronunciationRule } from "../videos/speech-line.js";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BASE = "https://api.elevenlabs.io";
const TIMEOUT_MS = 30_000;
export const MAX_SAMPLE_CHARS = 300;
const MAX_DAILY_CHARS = 40_000;
const KEEP_MS = 7 * 24 * 60 * 60_000;
const PRUNE_EVERY_MS = 60 * 60_000;

export interface CatalogVoice {
  id: string;
  name: string;
  source: "cuenta" | "biblioteca";
  gender: string;
  age: string;
  accent: string;
  style: string;
  useCase: string;
  language: string;
  description: string;
  previewUrl: string;
  publicOwnerId?: string;
}

export interface VoiceSearch {
  q?: string;
  gender?: "female" | "male";
  language?: string;
  accent?: string;
  page?: number;
}

export class CatalogError extends Error {
  constructor(
    message: string,
    readonly code: "permission" | "not_found" | "failed" | "limit",
  ) {
    super(message);
  }
}

type Raw = Record<string, unknown>;
const text = (value: unknown): string => (typeof value === "string" ? value : "");

function fromLibrary(raw: Raw): CatalogVoice {
  return { id: text(raw.voice_id), name: text(raw.name), source: "biblioteca", gender: text(raw.gender), age: text(raw.age), accent: text(raw.accent), style: text(raw.descriptive), useCase: text(raw.use_case), language: text(raw.language), description: text(raw.description).slice(0, 300), previewUrl: text(raw.preview_url), publicOwnerId: text(raw.public_owner_id) };
}

function fromAccount(raw: Raw): CatalogVoice {
  const labels = (raw.labels ?? {}) as Raw;
  return { id: text(raw.voice_id), name: text(raw.name), source: "cuenta", gender: text(labels.gender), age: text(labels.age), accent: text(labels.accent), style: text(labels.descriptive), useCase: text(labels.use_case), language: text(labels.language), description: text(raw.description).slice(0, 300), previewUrl: text(raw.preview_url) };
}

/** The voices ElevenLabs offers, and short samples of any of them with the model the videos use. */
export class VoiceCatalog {
  private readonly inFlight = new Map<string, Promise<Buffer>>();
  private spent = { day: "", chars: 0 };
  private prunedAt = 0;

  constructor(
    private readonly settings: { apiKey: string; model: string; languageCode: string; pronunciations?: () => readonly PronunciationRule[] },
    private readonly cacheDir: string,
    private readonly request: typeof fetch = fetch,
  ) {}

  async search(input: VoiceSearch): Promise<CatalogVoice[]> {
    const query = new URLSearchParams({ page_size: "30", page: String(input.page ?? 0), sort: "trending" });
    if (input.q) query.set("search", input.q);
    if (input.gender) query.set("gender", input.gender);
    if (input.language) query.set("language", input.language);
    if (input.accent) query.set("accent", input.accent);
    const body = (await this.json(`/v1/shared-voices?${query}`)) as { voices?: Raw[] };
    return (body.voices ?? []).map(fromLibrary).filter((voice) => voice.id);
  }

  async mine(): Promise<CatalogVoice[]> {
    const body = (await this.json("/v1/voices")) as { voices?: Raw[] };
    return (body.voices ?? []).map(fromAccount).filter((voice) => voice.id);
  }

  /** An MP3 of the text in that voice; a library voice is added to the account the first time it is heard. */
  sample(input: { voiceId: string; text: string; publicOwnerId?: string }, now = new Date()): Promise<Buffer> {
    const speech = speechText({ text: input.text.trim().slice(0, MAX_SAMPLE_CHARS) }, this.settings.pronunciations?.() ?? [], this.settings.model).said;
    const key = createHash("sha256").update(JSON.stringify({ speech, voice: input.voiceId, model: this.settings.model, language: this.settings.languageCode })).digest("hex").slice(0, 32);
    const path = join(this.cacheDir, `${key}.mp3`);
    if (existsSync(path)) return Promise.resolve(readFileSync(path));
    const running = this.inFlight.get(key);
    if (running) return running;
    const made = this.make(input, speech, path, now).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, made);
    return made;
  }

  private async make(input: { voiceId: string; publicOwnerId?: string }, speech: string, path: string, now: Date): Promise<Buffer> {
    this.spend(speech.length, now);
    let response = await this.speak(input.voiceId, speech);
    if (response.status === 404 && input.publicOwnerId) {
      await this.add(input.publicOwnerId, input.voiceId);
      response = await this.speak(input.voiceId, speech);
    }
    if (response.status === 401) throw new CatalogError("La clave de ElevenLabs no tiene permiso para esto.", "permission");
    if (response.status === 404 || response.status === 400) throw new CatalogError("Esa voz no se puede usar con la cuenta de ElevenLabs.", "not_found");
    if (!response.ok) throw new CatalogError("ElevenLabs no pudo generar la muestra.", "failed");
    const audio = Buffer.from(await response.arrayBuffer());
    mkdirSync(this.cacheDir, { recursive: true, mode: 0o700 });
    const temporary = `${path}.${process.pid}.part`;
    writeFileSync(temporary, audio, { mode: 0o600 });
    renameSync(temporary, path);
    this.prune(now);
    return audio;
  }

  private spend(chars: number, now: Date): void {
    const day = now.toISOString().slice(0, 10);
    if (this.spent.day !== day) this.spent = { day, chars: 0 };
    if (this.spent.chars + chars > MAX_DAILY_CHARS) throw new CatalogError("Se llegó al tope de pruebas de voz de hoy. Mañana siguen.", "limit");
    this.spent.chars += chars;
  }

  private prune(now: Date): void {
    if (now.getTime() - this.prunedAt < PRUNE_EVERY_MS) return;
    this.prunedAt = now.getTime();
    for (const name of readdirSync(this.cacheDir)) {
      const file = join(this.cacheDir, name);
      if (now.getTime() - statSync(file).mtimeMs > KEEP_MS) rmSync(file, { force: true });
    }
  }

  private speak(voiceId: string, speech: string): Promise<Response> {
    return this.call("POST", `/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_64`, { text: speech, model_id: this.settings.model, language_code: this.settings.languageCode, voice_settings: expressiveSettings(this.settings.model) });
  }

  private async add(owner: string, voiceId: string): Promise<void> {
    const response = await this.call("POST", `/v1/voices/add/${encodeURIComponent(owner)}/${encodeURIComponent(voiceId)}`, { new_name: `Ovante ${voiceId.slice(0, 6)}` });
    if (response.status === 401) throw new CatalogError("La clave de ElevenLabs no puede agregar voces de la biblioteca (falta el permiso de escribir voces).", "permission");
    if (!response.ok) throw new CatalogError("ElevenLabs no dejó agregar esa voz a la cuenta (¿cupo de voces lleno?).", "failed");
  }

  private async json(path: string): Promise<unknown> {
    const response = await this.call("GET", path);
    if (response.status === 401) throw new CatalogError("La clave de ElevenLabs no tiene permiso para leer voces.", "permission");
    if (!response.ok) throw new CatalogError("ElevenLabs no respondió.", "failed");
    return response.json();
  }

  private call(method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
    return this.request(`${BASE}${path}`, {
      method,
      headers: { "xi-api-key": this.settings.apiKey, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }
}
