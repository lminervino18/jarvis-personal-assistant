import { hasNativeFeature, nativeApp } from "../native/app.js";

/** Copies on a phone and a computer, also where the clipboard API is not allowed. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;opacity:0;top:0;left:0";
    document.body.append(area);
    area.contentEditable = "true";
    area.select();
    area.setSelectionRange(0, text.length);
    const done = document.execCommand("copy");
    area.remove();
    return done;
  }
}

export interface Shareable {
  title?: string;
  text?: string;
  url?: string;
}

/** What happened when sharing: the share sheet opened, the owner closed it, or there was none and it was copied (or not). */
export type ShareOutcome = "shared" | "cancelled" | "copied" | "failed";

function asText(content: Shareable): string {
  return [content.text, content.url].filter(Boolean).join("\n");
}

/**
 * Opens the iPhone's share sheet in the app, the browser's elsewhere, and copies when neither exists.
 * Opening a share sheet is not sending: the outcome only says what the owner saw.
 */
export async function shareContent(content: Shareable): Promise<ShareOutcome> {
  const app = nativeApp();
  if (app?.share && hasNativeFeature("share")) {
    try {
      const { completed } = await app.share(content);
      return completed ? "shared" : "cancelled";
    } catch {
      return (await copyText(asText(content))) ? "copied" : "failed";
    }
  }
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share(content);
      return "shared";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
    }
  }
  return (await copyText(asText(content))) ? "copied" : "failed";
}
