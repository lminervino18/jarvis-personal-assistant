import { normalizeAddress, ping } from "./lib/destinations.js";
import { DESTINATIONS, loadSettings, saveSettings } from "./lib/settings.js";
import { renderUpdate, updateAvailable } from "./lib/update.js";

const $ = (id) => document.getElementById(id);
const names = Object.keys(DESTINATIONS);

function read(name) {
  const url = $(`${name}-url`).value.trim();
  const token = $(`${name}-token`).value.trim();
  return url || token ? { url, token } : undefined;
}

const settings = await loadSettings();
$("self").value = settings.selfName;
$("auto").checked = settings.autoTranscribe;
for (const name of names) {
  $(`${name}-url`).value = settings.destinations[name]?.url ?? "";
  $(`${name}-token`).value = settings.destinations[name]?.token ?? "";
  $(`${name}-test`).addEventListener("click", async () => {
    const result = $(`${name}-result`);
    const destination = read(name);
    if (!destination?.url || !normalizeAddress(destination.url) || !destination.token) {
      result.className = "bad";
      result.textContent = "Falta la dirección (https://…) o la clave.";
      return;
    }
    const base = normalizeAddress(destination.url);
    result.className = "muted";
    result.textContent = "Probando…";
    try {
      if (!(await chrome.permissions.request({ origins: [`${base}/*`] }))) {
        result.className = "bad";
        result.textContent = "Chrome necesita tu permiso para hablar con ese servidor. Tocá Probar de nuevo y aceptá.";
        return;
      }
      const answer = await ping(fetch, base, destination.token);
      result.className = "ok";
      result.textContent = `Conectado como ${answer.name}.`;
    } catch (error) {
      result.className = "bad";
      const message = error instanceof Error ? error.message : "No conecta.";
      result.textContent = message.includes("(404)") ? "Ese servidor todavía no tiene la parte de reuniones (falta actualizarlo)." : message;
    }
  });
}

$("save").addEventListener("click", async () => {
  const destinations = {};
  const origins = [];
  for (const name of names) {
    const destination = read(name);
    if (!destination) continue;
    const url = normalizeAddress(destination.url);
    if (!url || !destination.token) {
      $("saved").className = "bad";
      $("saved").textContent = `${DESTINATIONS[name].short}: la dirección tiene que ser https://… y falta la clave o está mal.`;
      return;
    }
    destinations[name] = { url, token: destination.token };
    origins.push(`${url}/*`);
  }
  if (origins.length > 0 && !(await chrome.permissions.request({ origins }))) {
    $("saved").className = "bad";
    $("saved").textContent = "Sin permiso para hablar con esos servidores no puedo enviar reuniones.";
    return;
  }
  $("saved").className = "ok";
  await saveSettings({ selfName: $("self").value.trim(), autoTranscribe: $("auto").checked, destinations });
  $("saved").textContent = "Guardado.";
  setTimeout(() => ($("saved").textContent = ""), 2500);
});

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

renderUpdate(document.getElementById("update"), await updateAvailable("reuniones"));
