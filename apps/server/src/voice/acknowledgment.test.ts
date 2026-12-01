import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AckLibrary, ackForTool } from "./acknowledgment.js";
import { FixtureSpeechEngine } from "./fixture-providers.js";
import { QueuedReplySpeaker } from "./reply-speaker.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("spoken acknowledgments", () => {
  it("picks a phrase that matches the tool and never claims it is done", () => {
    expect(ackForTool("mcp__jarvis__youtube_search")).toBe("search");
    expect(ackForTool("mcp__jarvis__whatsapp_get_messages")).toBe("search");
    expect(ackForTool("mcp__jarvis__video_create")).toBe("prepare");
    expect(ackForTool("mcp__jarvis__whatsapp_send")).toBe("check");
  });

  it("synthesizes each phrase once and reuses it from disk after a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jarvis-acks-"));
    dirs.push(dir);
    const first = new FixtureSpeechEngine();
    await new AckLibrary(first, dir, "voz:modelo").warm();
    expect(first.spoken).toEqual(["Dame un momento.", "Lo estoy buscando.", "Ya lo estoy preparando.", "Dame un momento, lo reviso."]);
    const again = new FixtureSpeechEngine();
    const library = new AckLibrary(again, dir, "voz:modelo");
    await library.warm();
    expect(again.spoken).toEqual([]);
    expect(library.get("search")?.byteLength).toBeGreaterThan(0);
  });

  it("plays before the reply, once, and not after the reply was heard", async () => {
    const acks = new AckLibrary(new FixtureSpeechEngine(), undefined, "t");
    await acks.warm();
    const written: string[] = [];
    const sink = { begin: () => written.push("begin"), write: () => true, waitForDrain: async () => {}, end: () => written.push("end") };
    const speaker = new QueuedReplySpeaker({ engine: new FixtureSpeechEngine(), output: { encoding: "pcm_s16le", sampleRate: 16000, channels: 1 }, sink, signal: new AbortController().signal, effectIntensity: 0, acks });
    expect(speaker.acknowledge("generic")).toBe(true);
    expect(speaker.acknowledge("search")).toBe(false);
    speaker.textDelta("Listo, ahí está.");
    await speaker.finish();
    expect(written.filter((step) => step === "begin")).toHaveLength(1);
    expect(speaker.audioMs).toBeGreaterThan(0);
    const late = new QueuedReplySpeaker({ engine: new FixtureSpeechEngine(), output: { encoding: "pcm_s16le", sampleRate: 16000, channels: 1 }, sink, signal: new AbortController().signal, effectIntensity: 0, acks });
    late.textDelta("Ya.");
    await late.finish();
    expect(late.acknowledge("generic")).toBe(false);
  });
});
