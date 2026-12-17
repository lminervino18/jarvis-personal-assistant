import { afterEach, describe, expect, it, vi } from "vitest";
import { haptic } from "./haptics.js";

afterEach(() => vi.unstubAllGlobals());

describe("haptics", () => {
  it("vibrates briefly where the browser can", () => {
    const vibrate = vi.fn();
    vi.stubGlobal("navigator", { vibrate });
    haptic();
    expect(vibrate).toHaveBeenCalledWith(12);
  });

  it.each([
    ["JARVIS-iOS", []],
    ["JARVIS-iOS MicLockHaptic/1", [["Jarvis", "micLockHaptic", {}]]],
  ] as const)("requests a native lock impact only on supported builds (%s)", (userAgent, expected) => {
    const nativePromise = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { userAgent });
    vi.stubGlobal("window", { navigator, Capacitor: { isNativePlatform: () => true, nativePromise, nativeCallback: vi.fn() } });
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
