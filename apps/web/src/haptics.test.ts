import { afterEach, describe, expect, it, vi } from "vitest";
import { haptic } from "./haptics.js";
import { loadNativeFeatures, type JarvisApp } from "./native/app.js";

afterEach(() => vi.unstubAllGlobals());

describe("haptics", () => {
  it("vibrates briefly where the browser can", () => {
    const vibrate = vi.fn();
    vi.stubGlobal("navigator", { vibrate });
    haptic();
    expect(vibrate).toHaveBeenCalledWith(12);
  });

  it.each([
    [[], []],
    [["haptic"], [["Jarvis", "haptic", { style: "light" }]]],
  ] as const)("asks the app for the lock's tap only when its build plays taps (%j)", async (features, expected) => {
    await loadNativeFeatures({ info: async () => ({ apnsEnvironment: "production", version: "1.0", build: "53", features: [...features] }) } as unknown as JarvisApp);
    const nativePromise = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { userAgent: "JARVIS-iOS" });
    vi.stubGlobal("window", { navigator, Capacitor: { isNativePlatform: () => true, nativePromise, nativeCallback: vi.fn() } });
    vi.stubGlobal("document", undefined);
    haptic();
    haptic("lock");
    haptic("cancel");
    expect(nativePromise.mock.calls).toEqual(expected);
  });

  it("gives a distinct pulse when the recording locks and a longer one when it is cancelled", () => {
    const vibrate = vi.fn();
    vi.stubGlobal("navigator", { vibrate });
    haptic("lock");
    haptic("cancel");
    expect(vibrate).toHaveBeenNthCalledWith(1, 18);
    expect(vibrate).toHaveBeenNthCalledWith(2, 28);
  });
});
