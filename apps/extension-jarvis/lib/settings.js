import { normalizeAddress } from "./jarvis.js";

export async function loadSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return { selfName: "", jarvis: null, listenOnOpen: true, ...settings };
}

export async function saveSettings(settings) {
  await chrome.storage.local.set({ settings });
}

export function jarvisTarget(settings) {
  const base = settings.jarvis?.url ? normalizeAddress(settings.jarvis.url) : null;
  return base && settings.jarvis?.token ? { base, token: settings.jarvis.token } : null;
}
