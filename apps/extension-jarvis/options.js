import { normalizeAddress, ping } from "./lib/jarvis.js";
import { loadSettings, saveSettings } from "./lib/settings.js";
import { renderUpdate, updateAvailable } from "./lib/update.js";

const $ = (id) => document.getElementById(id);
const settings = await loadSettings();
$("self").value = settings.selfName;
$("url").value = settings.jarvis?.url ?? "";
$("token").value = settings.jarvis?.token ?? "";

$("test").addEventListener("click", async () => {
  const result = $("result");
  const base = normalizeAddress($("url").value);
  const token = $("token").value.trim();
  if (!base || !token) {
    result.className = "bad";
    result.textContent = "Falta la dirección (https://…) o la clave.";
    return;
  }
  result.className = "muted";
  result.textContent = "Probando…";
  try {
    const answer = await ping(fetch, base, token);
    if (!answer.assistant) throw new Error("Esa clave es del Grabador de reuniones. Creá la de JARVIS.");
    result.className = "ok";
    result.textContent = `Conectado como ${answer.name}.`;
  } catch (error) {
    result.className = "bad";
    result.textContent = error instanceof Error ? error.message : "No conecta.";
  }
});

const stored = (await chrome.storage.local.get("widget")).widget;
$("listen").checked = stored?.prefs?.listen !== false;

$("save").addEventListener("click", async () => {
  const current = (await chrome.storage.local.get("widget")).widget ?? {};
  await chrome.storage.local.set({ widget: { ...current, prefs: { ...(current.prefs ?? {}), listen: $("listen").checked } } });
  const url = $("url").value.trim();
  const token = $("token").value.trim();
  const base = url ? normalizeAddress(url) : null;
  if (url && (!base || !token)) {
    $("saved").className = "bad";
    $("saved").textContent = "La dirección tiene que ser https://… y falta la clave.";
    return;
  }
  await saveSettings({ selfName: $("self").value.trim(), jarvis: base ? { url: base, token } : null });
  $("saved").className = "ok";
  $("saved").textContent = "Guardado.";
  setTimeout(() => ($("saved").textContent = ""), 2500);
});

const commands = await chrome.commands.getAll();
const toggle = commands.find((command) => command.name === "toggle-panel");
$("shortcut").textContent = toggle?.shortcut || "sin atajo (elegí uno)";
$("shortcuts").addEventListener("click", () => void chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));

$("mic").addEventListener("click", async () => {
  const result = $("mic-result");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    result.className = "ok";
    result.textContent = "Listo, el micrófono quedó permitido.";
  } catch {
    result.className = "bad";
    result.textContent = "Chrome lo bloqueó. Permitilo en el candado de la barra de direcciones.";
  }
});

renderUpdate(document.getElementById("update"), await updateAvailable("jarvis"));
