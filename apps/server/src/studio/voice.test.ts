import { describe, expect, it } from "vitest";
import { StudioVoices } from "./voice.js";

describe("StudioVoices", () => {
  const elevenLabs = { apiKey: "k", voiceId: "v", model: "eleven_flash_v2_5", languageCode: "es", roboticIntensity: 0.4 };

  it("narrates with ElevenLabs, plain or as JARVIS", () => {
    const voices = new StudioVoices({ elevenLabs }, "/tmp/x");
    expect([voices.choose("natural")?.id, voices.choose("jarvis")?.id]).toEqual(["elevenlabs-natural", "elevenlabs-jarvis"]);
    expect(voices.choose("none")).toBeUndefined();
  });

  it("has no voice when nothing is configured", () => {
    expect(new StudioVoices({}, "/tmp/x").choose("natural")).toBeUndefined();
  });
});
