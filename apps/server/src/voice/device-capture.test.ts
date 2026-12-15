import { afterEach, describe, expect, it, vi } from "vitest";
import { DeviceCapture } from "./device-capture.js";
import type { SpeechCapture } from "./types.js";

function serverCapture() {
  const result = (text: string) => Promise.resolve({ text, provider: "whisper", latencyMs: 300, audioMs: 1000 });
  const pushed: Uint8Array[] = [];
  const capture: SpeechCapture & { pushed: Uint8Array[] } = {
    pushed,
    push: (pcm) => pushed.push(pcm),
    peek: vi.fn(() => result("lo que oyó el server")),
    finish: vi.fn(() => result("todo lo que oyó el server")),
    finishUpTo: vi.fn(() => result("solo el dueño")),
    cancel: vi.fn(),
  };
  return capture;
}

afterEach(() => vi.useRealTimers());

describe("DeviceCapture", () => {
  it("answers each pause and the end with the phone's text, and never asks the server to transcribe", async () => {
    const server = serverCapture();
    const device = new DeviceCapture(server, 16000);
    device.push(new Uint8Array(32000));
    const pause = device.peek();
    device.hear(" Poneme una alarma ", 1000, false);
    expect(await pause).toMatchObject({ text: "Poneme una alarma", provider: "iphone", audioMs: 1000 });
    const end = device.finish();
    device.hear("Poneme una alarma a las siete", 1000, true);
    expect((await end).text).toBe("Poneme una alarma a las siete");
    expect(server.pushed).toHaveLength(1);
    expect(server.peek).not.toHaveBeenCalled();
    expect(server.finish).not.toHaveBeenCalled();
  });

  it("uses the final text that came before the server asked for it", async () => {
    const device = new DeviceCapture(serverCapture(), 16000);
    device.hear("Listo", 0, true);
    expect((await device.finish()).text).toBe("Listo");
    expect((await device.peek()).text).toBe("Listo");
  });

  it("transcribes on the server when the phone's text is late", async () => {
    vi.useFakeTimers();
    const server = serverCapture();
    const device = new DeviceCapture(server, 16000, 1500);
    const pause = device.peek();
    const end = device.finish();
    await vi.advanceTimersByTimeAsync(1500);
    expect((await pause).text).toBe("lo que oyó el server");
    expect((await end).text).toBe("todo lo que oyó el server");
    device.hear("tarde", 0, true);
  });

  it("ignores a late text for an earlier pause and waits for the one that covers the latest audio", async () => {
    const device = new DeviceCapture(serverCapture(), 16000);
    device.push(new Uint8Array(16000));
    device.push(new Uint8Array(16000));
    const pause = device.peek();
    device.hear("Poneme", 500, false);
    device.hear("Poneme una alarma", 1000, false);
    expect((await pause).text).toBe("Poneme una alarma");
  });

  it("leaves the part said by others to the server, which can cut the audio", async () => {
    const server = serverCapture();
    const device = new DeviceCapture(server, 16000);
    expect((await device.finishUpTo(16000)).text).toBe("solo el dueño");
    expect(server.finishUpTo).toHaveBeenCalledWith(16000);
  });

  it("a pause's text does not end the utterance", async () => {
    vi.useFakeTimers();
    const device = new DeviceCapture(serverCapture(), 16000, 1500);
    const end = device.finish();
    device.hear("a medias", 0, false);
    await vi.advanceTimersByTimeAsync(100);
    device.hear("a medias y completo", 0, true);
    expect((await end).text).toBe("a medias y completo");
  });
});
