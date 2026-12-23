import { encodeWav } from "../voice/pcm.js";
import { PiperEngine } from "../voice/piper-tts.js";

export function callVoiceSpeaker(baseUrl: string, sampleRate: number): (text: string) => Promise<Buffer> {
  const engine = new PiperEngine({ baseUrl, sampleRate });
  return async (text) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of engine.synthesize(text, { signal: AbortSignal.timeout(20_000), previousText: undefined })) chunks.push(chunk);
    return Buffer.from(encodeWav(Buffer.concat(chunks), sampleRate));
  };
}
