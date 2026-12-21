import { updateAvailable } from "./lib/update.js";
import { MAX_STEPS, describeAction, isHttpUrl } from "./lib/actions.js";
import { plainSpeech } from "./lib/jarvis.js";
import { jarvisTarget, loadSettings } from "./lib/settings.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const agents = new Map();
const speakCache = new Map();
const SESSION_IDLE_MS = 5 * 60_000;
const SHOT_WIDTH = 1100;

const toBase64 = (buffer) => {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
};
const fromBase64 = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

async function quickSession({ touch }) {
  const { quick } = await chrome.storage.session.get("quick");
  const now = Date.now();
  const fresh = !quick || now - quick.at > SESSION_IDLE_MS;
  const next = fresh ? { id: crypto.randomUUID(), at: now } : { id: quick.id, at: touch ? now : quick.at };
  await chrome.storage.session.set({ quick: next });
  return { id: next.id, fresh };
}

async function tabsInUse() {
  return (await chrome.storage.session.get("tabs")).tabs ?? {};
}

let tabWrites = Promise.resolve();

function useTab(key, tabId) {
  tabWrites = tabWrites.then(async () => {
    const tabs = await tabsInUse();
    tabs[key] = tabId;
    await chrome.storage.session.set({ tabs });
  });
  return tabWrites;
}

async function offscreenOpen() {
  return (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length > 0;
}

async function toOffscreen(message) {
  if (!(await offscreenOpen())) {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["USER_MEDIA", "AUDIO_PLAYBACK"],
      justification: "Escuchar tu voz y reproducir las respuestas de JARVIS.",
    });
  }
  return chrome.runtime.sendMessage({ target: "offscreen", ...message });
}

async function closeOffscreenIfIdle() {
  const tabs = await tabsInUse();
  if (tabs.voice == null && tabs.play == null && (await offscreenOpen())) await chrome.offscreen.closeDocument();
}

async function jarvisFetch(path, init, off = "El asistente de JARVIS está apagado.") {
  const target = jarvisTarget(await loadSettings());
  if (!target) throw new Error("Conectá JARVIS en las opciones de la extensión (con una dirección https).");
  let response;
  try {
    response = await fetch(`${target.base}${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${target.token}` } });
  } catch {
    throw new Error("No pude hablar con JARVIS. ¿Tenés internet?");
  }
  if (response.status === 401) throw new Error("La clave de JARVIS ya no sirve. Creá otra en la página /extension de JARVIS.");
  if (response.status === 503) throw new Error(off);
  if (response.status === 413) throw new Error("Eso es demasiado largo. Probá con algo más corto.");
  if (response.status === 429) throw new Error("Muchas consultas seguidas. Esperá un minuto.");
  if (response.status === 400) throw new Error("JARVIS no entendió ese pedido. Probá de otra forma.");
  if (!response.ok) throw new Error("JARVIS no pudo contestar. Probá de nuevo.");
  return response;
}

async function jarvis(path, body) {
  const response = await jarvisFetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return response.json();
}

async function shrink(dataUrl) {
  try {
    const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
    const scale = Math.min(1, SHOT_WIDTH / bitmap.width);
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.6 });
    return `data:image/jpeg;base64,${toBase64(await blob.arrayBuffer())}`;
  } catch {
    return dataUrl;
  }
}

async function capture(tab) {
  await chrome.tabs.sendMessage(tab.id, { type: "hide-panel" }).catch(() => undefined);
  await sleep(120);
  try {
    return await shrink(await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 60 }));
  } catch {
    return undefined;
  } finally {
    await chrome.tabs.sendMessage(tab.id, { type: "show-panel" }).catch(() => undefined);
  }
}

async function ask(tab, { question, withScreen }) {
  const page = await chrome.tabs.sendMessage(tab.id, { type: "page-info" });
  const screenshot = withScreen ? await capture(tab) : undefined;
  const { id } = await quickSession({ touch: true });
  const { answer } = await jarvis("/api/extension/ask", { question, page, session: id, ...(screenshot ? { screenshot } : {}) });
  return answer;
}

function forward(tabId, message) {
  if (tabId == null) return Promise.resolve();
  return chrome.tabs.sendMessage(tabId, message).catch(() => undefined);
}

async function voiceStart(tabId) {
  const answer = await toOffscreen({ type: "voice-start" });
  if (!answer?.ok) {
    await closeOffscreenIfIdle();
    return { ok: false, error: answer?.error === "mic" ? "Falta permitir el micrófono: abrí las opciones de la extensión y tocá «Permitir micrófono»." : "No pude usar el micrófono." };
  }
  await useTab("voice", tabId);
  return { ok: true };
}

async function voiceStop() {
  await useTab("voice", null);
  const answer = await toOffscreen({ type: "voice-stop" });
  await closeOffscreenIfIdle();
  if (!answer?.ok) return { error: "No te escuché. Probá de nuevo." };
  const response = await jarvisFetch("/api/extension/transcribe", { method: "POST", headers: { "content-type": "audio/webm" }, body: fromBase64(answer.audio) }, "La voz de JARVIS está apagada.");
  const { text } = await response.json();
  return text ? { text } : { error: "No te entendí. Probá de nuevo." };
}

async function speak(tabId, text) {
  let audio = speakCache.get(text);
  if (!audio) {
    const response = await jarvisFetch(
      "/api/extension/speak",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: plainSpeech(text) }) },
      "La voz de JARVIS no está disponible.",
    );
    audio = toBase64(await response.arrayBuffer());
    if (text.length < 120) {
      speakCache.set(text, audio);
      if (speakCache.size > 20) speakCache.delete(speakCache.keys().next().value);
    }
  }
  await useTab("play", tabId);
  const answer = await toOffscreen({ type: "play", audio });
  if (!answer?.ok) {
    await useTab("play", null);
    await closeOffscreenIfIdle();
    throw new Error("No pude reproducir la voz.");
  }
  return { ok: true };
}

async function stopSound({ recording }) {
  const tabs = await tabsInUse();
  if (await offscreenOpen()) {
    await chrome.runtime.sendMessage({ target: "offscreen", type: "play-stop" }).catch(() => undefined);
    if (recording) await chrome.runtime.sendMessage({ target: "offscreen", type: "voice-cancel" }).catch(() => undefined);
  }
  await useTab("play", null);
  if (recording || tabs.voice == null) await useTab("voice", null);
  await closeOffscreenIfIdle();
  return { ok: true };
}

function emit(tabId, event) {
  return forward(tabId, { type: "agent-event", event });
}

async function waitForTab(tabId) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete") return;
    await sleep(500);
  }
}

async function snapshot(tabId) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      return await chrome.tabs.sendMessage(tabId, { type: "snapshot" });
    } catch {
      await sleep(500);
    }
  }
  throw new Error("No pude leer esta página.");
}

async function perform(tabId, action) {
  if (action.type === "goto") {
    if (!isHttpUrl(action.url)) return "dirección no válida";
    await chrome.tabs.update(tabId, { url: action.url });
    await sleep(800);
    await waitForTab(tabId);
    return "abierta";
  }
  if (action.type === "wait") {
    await sleep(1500);
    return "listo";
  }
  const result = await chrome.tabs.sendMessage(tabId, { type: "perform", action });
  await sleep(900);
  await waitForTab(tabId);
  return result?.result ?? "hecho";
}

async function drive(tab, goal) {
  if (agents.has(tab.id)) return emit(tab.id, { kind: "error", text: "Ya estoy haciendo algo en esta pestaña. Frenalo antes." });
  const state = { stop: false };
  agents.set(tab.id, state);
  const steps = [];
  try {
    for (let index = 0; index < MAX_STEPS && !state.stop; index += 1) {
      const page = await snapshot(tab.id);
      const screenshot = await capture(tab);
      const { say, action } = await jarvis("/api/extension/drive", { goal, page, steps, ...(screenshot ? { screenshot } : {}) });
      if (state.stop) break;
      if (action.type === "done") return emit(tab.id, { kind: "done", text: say });
      if (action.type === "ask") return emit(tab.id, { kind: "ask", text: action.question, say, goal });
      await emit(tab.id, { kind: "step", text: say || describeAction(action) });
      const result = await perform(tab.id, action);
      steps.push({ say, action: describeAction(action), result });
    }
    return emit(tab.id, { kind: state.stop ? "stopped" : "limit", text: state.stop ? "Frenado." : "Llegué al límite de pasos. Decime si sigo." });
  } catch (error) {
    return emit(tab.id, { kind: "error", text: error instanceof Error ? error.message : "Algo falló." });
  } finally {
    agents.delete(tab.id);
  }
}

async function onMessage(message, sender) {
  const tabId = sender.tab?.id;
  switch (message.type) {
    case "panel-opened": {
      const settings = await loadSettings();
      const { fresh } = await quickSession({ touch: false });
      return { fresh, name: settings.selfName, ready: Boolean(jarvisTarget(settings)) };
    }
    case "update":
      return { update: await updateAvailable("jarvis") };
    case "new-session":
      await chrome.storage.session.set({ quick: { id: crypto.randomUUID(), at: Date.now() } });
      return { ok: true };
    case "jarvis-ready":
      return { ready: Boolean(jarvisTarget(await loadSettings())) };
    case "ask":
      try {
        return { answer: await ask(sender.tab, message) };
      } catch (error) {
        return { error: error instanceof Error ? error.message : "Algo falló." };
      }
    case "agent-start":
      void drive(sender.tab, message.goal);
      return { ok: true };
    case "agent-stop":
      if (agents.has(tabId)) agents.get(tabId).stop = true;
      else await emit(tabId, { kind: "stopped", text: "Frenado." });
      return { ok: true };
    case "voice-start":
      return voiceStart(tabId);
    case "voice-stop":
      return voiceStop();
    case "voice-cancel":
      return stopSound({ recording: true });
    case "speak":
      try {
        return await speak(tabId, message.text);
      } catch (error) {
        return { error: error instanceof Error ? error.message : "Algo falló." };
      }
    case "play-stop":
      return stopSound({ recording: false });
    case "voice-level": {
      const tabs = await tabsInUse();
      await forward(message.source === "input" ? tabs.voice : tabs.play, message);
      return undefined;
    }
    case "voice-auto-stop":
      await forward((await tabsInUse()).voice, { type: "voice-auto-stop" });
      return undefined;
    case "play-ended": {
      const tabs = await tabsInUse();
      await useTab("play", null);
      await forward(tabs.play, { type: "play-ended" });
      await closeOffscreenIfIdle();
      return undefined;
    }
    default:
      return undefined;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target === "offscreen") return false;
  onMessage(message, sender).then(sendResponse, (error) => sendResponse({ error: error instanceof Error ? error.message : "Algo falló." }));
  return true;
});

const INJECT_WAIT_MS = 150;
const INJECT_TRIES = 12;
const REFUSAL_MS = 4000;

async function reachPanel(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "toggle-panel" });
    return true;
  } catch {
    return false;
  }
}

async function refusePanel(tabId) {
  await chrome.action.setBadgeBackgroundColor({ tabId, color: "#c0392b" });
  await chrome.action.setBadgeText({ tabId, text: "!" });
  await chrome.action.setTitle({ tabId, title: "JARVIS no puede abrirse en esta página: Chrome no deja a las extensiones entrar acá (probá en otra pestaña)." });
  setTimeout(() => {
    void chrome.action.setBadgeText({ tabId, text: "" }).catch(() => undefined);
    void chrome.action.setTitle({ tabId, title: "JARVIS (Alt+J)" }).catch(() => undefined);
  }, REFUSAL_MS);
}

async function togglePanel(tab) {
  if (!tab?.id) return;
  if (await reachPanel(tab.id)) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content/panel.js"] });
  } catch {
    await refusePanel(tab.id);
    return;
  }
  for (let attempt = 0; attempt < INJECT_TRIES; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, INJECT_WAIT_MS));
    if (await reachPanel(tab.id)) return;
  }
  await refusePanel(tab.id);
}

chrome.action.onClicked.addListener(togglePanel);

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "toggle-panel") return;
  const [active] = tab?.id ? [tab] : await chrome.tabs.query({ active: true, currentWindow: true });
  await togglePanel(active);
});

async function releaseTab(tabId) {
  const tabs = await tabsInUse();
  if (tabs.voice === tabId || tabs.play === tabId) await stopSound({ recording: tabs.voice === tabId });
}

chrome.tabs.onRemoved.addListener((tabId) => void releaseTab(tabId));
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "loading") void releaseTab(tabId);
});
