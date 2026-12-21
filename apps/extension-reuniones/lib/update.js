const TTL_MS = 6 * 60 * 60 * 1000;
const FAILED_TTL_MS = 15 * 60 * 1000;
const TIMEOUT_MS = 3000;

export function isNewer(latest, current) {
  const a = String(latest).split(".").map(Number);
  const b = String(current).split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const x = a[index] ?? 0;
    const y = b[index] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

function sameOrigin(link, origin) {
  try {
    return new URL(link).origin === origin ? link : null;
  } catch {
    return null;
  }
}

export async function fetchLatest(fetchImpl, origin, kind, current) {
  const response = await fetchImpl(`${origin}/extension/version/${kind}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) return null;
  const info = await response.json();
  if (typeof info.version !== "string" || !isNewer(info.version, current)) return null;
  return { version: info.version, zip: sameOrigin(info.zip, origin), guide: sameOrigin(info.guide, origin) };
}

export async function updateAvailable(kind) {
  const current = chrome.runtime.getManifest().version;
  const { update } = await chrome.storage.local.get("update");
  if (update && update.current === current && Date.now() - update.at < (update.failed ? FAILED_TTL_MS : TTL_MS)) return update.info;
  let info;
  let failed = false;
  try {
    const { origin } = await (await fetch(chrome.runtime.getURL("update.json"))).json();
    info = await fetchLatest(fetch, origin, kind, current);
  } catch {
    info = null;
    failed = true;
  }
  await chrome.storage.local.set({ update: { at: Date.now(), current, info, failed } });
  return info;
}

export function renderUpdate(box, info) {
  box.hidden = !info;
  box.replaceChildren();
  if (!info) return;
  box.append(`Hay una versión nueva (${info.version}). `);
  for (const [label, href] of [["Descargar el zip", info.zip], ["Ver la guía", info.guide]]) {
    if (!href) continue;
    const link = document.createElement("a");
    link.textContent = label;
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    box.append(link, " ");
  }
}
