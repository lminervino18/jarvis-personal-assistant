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

  it("gives a distinct pattern when the recording locks and a longer one when it is cancelled", () => {
    const vibrate = vi.fn();
    vi.stubGlobal("navigator", { vibrate });
    haptic("lock");
    haptic("cancel");
    expect(vibrate).toHaveBeenNthCalledWith(1, [10, 35, 24]);
    expect(vibrate).toHaveBeenNthCalledWith(2, 28);
  });
});
