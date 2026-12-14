import { afterEach, describe, expect, it, vi } from "vitest";
import { sendTestNotification } from "./api.js";

afterEach(() => vi.unstubAllGlobals());

describe("test notification", () => {
  it("asks the server for a test alert and says whether it was queued", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ queued: true }), { status: 202 }));
    vi.stubGlobal("fetch", fetch);
    await expect(sendTestNotification()).resolves.toBe(true);
    expect(fetch).toHaveBeenCalledWith("/api/notifications/test", { method: "POST", credentials: "same-origin" });
    fetch.mockResolvedValueOnce(new Response("", { status: 401 }));
    await expect(sendTestNotification()).resolves.toBe(false);
    fetch.mockRejectedValueOnce(new TypeError("offline"));
    await expect(sendTestNotification()).resolves.toBe(false);
  });
});
