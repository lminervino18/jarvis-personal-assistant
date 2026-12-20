export const DESTINATIONS = {
  jarvis: { label: "JARVIS", short: "JARVIS" },
  workspace: { label: "Lorenzo + Juan (el workspace)", short: "Lorenzo + Juan" },
};

const DEFAULTS = { selfName: "", autoTranscribe: true, destinations: {} };

export async function loadSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return { ...DEFAULTS, ...settings, destinations: { ...(settings?.destinations ?? {}) } };
}

export async function saveSettings(settings) {
  await chrome.storage.local.set({ settings });
}

export function configured(settings) {
  return Object.entries(settings.destinations).filter(([, destination]) => destination?.url && destination?.token);
}
