import { describe, expect, it, vi } from "vitest";
import { VoiceHealth, type VoiceProbe } from "./voice-health.js";

describe("voice health", () => {
  it("asks the provider once and keeps the answer for a while", async () => {
    let now = 0;
    const probe = vi.fn<VoiceProbe>(async () => ({ available: true }));
    const health = new VoiceHealth(probe, () => now);
    expect(await Promise.all([health.check(), health.check()])).toEqual([{ available: true }, { available: true }]);
    now = 30_000;
    await health.check();
    expect(probe).toHaveBeenCalledTimes(1);
    now = 61_000;
    await health.check();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("remembers a refusal only the owner can fix until the voice speaks again", async () => {
    const health = new VoiceHealth();
    expect(await health.check()).toEqual({ available: true });
    health.failed("ElevenLabs se quedó sin créditos");
    expect(await health.check()).toEqual({ available: false, reason: "ElevenLabs se quedó sin créditos" });
    health.spoke();
    expect(await health.check()).toEqual({ available: true });
  });

  it("lets the provider's own check clear an old refusal, and falls back to it when the provider cannot tell", async () => {
    let answer: Awaited<ReturnType<VoiceProbe>> = undefined;
    let now = 0;
    const health = new VoiceHealth(async () => answer, () => now);
    health.failed("ElevenLabs rechazó la clave de la API");
    expect(await health.check()).toMatchObject({ available: false });
    answer = { available: true };
    now = 16_000;
    expect(await health.check()).toEqual({ available: true });
  });

  it("treats a probe that throws as not knowing, and gives it a deadline", async () => {
    let signal: AbortSignal | undefined;
    const health = new VoiceHealth(async (given) => {
      signal = given;
      throw new Error("network");
    });
    expect(await health.check()).toEqual({ available: true });
    expect(signal?.aborted).toBe(false);
  });
});
