import { MAX_STEPS, describeAction, isHttpUrl } from "./lib/actions.js";
import { deleteMeeting, getMeeting, getSegments, saveMeeting, saveSegments } from "./lib/store.js";
import { normalizeAddress } from "./lib/destinations.js";
import { loadSettings } from "./lib/settings.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const agents = new Map();
const finishing = new Set();

async function readCalls() {
  const { calls } = await chrome.storage.session.get("calls");
  return calls ?? {};
}

async function writeCalls(calls) {
  await chrome.storage.session.set({ calls });
}

async function badge(tabId, text, color) {
  await chrome.action.setBadgeText({ tabId, text });
  if (color) await chrome.action.setBadgeBackgroundColor({ tabId, color });
}

async function ensureOffscreen() {
  const open = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (open.length > 0) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["USER_MEDIA", "AUDIO_PLAYBACK"],
    justification: "Grabar la pestaña de la reunión y su audio mientras dura la llamada.",
  });
}

async function toOffscreen(message) {
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ target: "offscreen", ...message });
}

async function joinCall(tabId, info) {
  const calls = await readCalls();
  if (calls[tabId]) return calls[tabId];
  const startedAt = new Date().toISOString();
  const call = { clientId: crypto.randomUUID(), code: info.code, title: info.title, startedAt, recording: false };
  calls[tabId] = call;
  await writeCalls(calls);
  await saveMeeting({ clientId: call.clientId, code: call.code, title: call.title, startedAt, endedAt: null, hasVideo: false, state: "open" });
  await badge(tabId, "REC?", "#b8860b");
  return call;
}

async function startRecording(tabId, streamId) {
  const calls = await readCalls();
  const call = calls[tabId];
  if (!call) return { ok: false, error: "Esta pestaña no es una reunión." };
  if (call.recording) return { ok: true };
  const earlier = await getMeeting(call.clientId);
  if (earlier?.hasVideo) return { ok: false, error: "Esta reunión ya tiene una grabación. Terminala y guardala." };
  const answer = await toOffscreen({ type: "start", streamId, clientId: call.clientId });
  if (!answer?.ok) return { ok: false, error: answer?.error ?? "No pude empezar a grabar." };
  call.recording = true;
  await writeCalls(calls);
  const meeting = await getMeeting(call.clientId);
  await saveMeeting({ ...meeting, hasVideo: true });
  await badge(tabId, "REC", "#c62828");
  return { ok: true, micMissing: Boolean(answer.micMissing) };
}

async function stopRecording(tabId) {
  const calls = await readCalls();
  const call = calls[tabId];
  if (!call?.recording) return;
  await toOffscreen({ type: "stop" });
  call.recording = false;
  await writeCalls(calls);
  const open = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (open.length > 0) await chrome.offscreen.closeDocument();
}

async function finishCall(tabId) {
  if (finishing.has(tabId)) return;
  finishing.add(tabId);
  try {
    await finishCallOnce(tabId);
  } finally {
    finishing.delete(tabId);
  }
}

async function finishCallOnce(tabId) {
  const calls = await readCalls();
  const call = calls[tabId];
  if (!call) return;
  await stopRecording(tabId);
  delete calls[tabId];
  await writeCalls(calls);
  await badge(tabId, "");
  const meeting = await getMeeting(call.clientId);
  const segments = await getSegments(call.clientId);
  if (!meeting || (!meeting.hasVideo && segments.length === 0)) {
    await deleteMeeting(call.clientId);
    return;
  }
  await saveMeeting({ ...meeting, endedAt: new Date().toISOString(), state: "pending" });
  await chrome.tabs.create({ url: chrome.runtime.getURL(`finish.html?id=${call.clientId}`) });
}

async function toggleRecording(tab) {
  const calls = await readCalls();
  const call = calls[tab.id];
  if (!call) return;
  if (call.recording) {
    await stopRecording(tab.id);
    await badge(tab.id, "REC?", "#b8860b");
    return;
  }
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  await startRecording(tab.id, streamId);
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (!tab?.id) [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  if (command === "toggle-panel") await chrome.tabs.sendMessage(tab.id, { type: "toggle-panel" }).catch(() => undefined);
  if (command === "toggle-recording") await toggleRecording(tab).catch(() => undefined);
});

async function jarvis(path, body) {
  const settings = await loadSettings();
  const destination = settings.destinations.jarvis;
  const base = destination?.url ? normalizeAddress(destination.url) : null;
  if (!base || !destination?.token) throw new Error("Conectá JARVIS en las opciones de la extensión (con una dirección https).");
  let response;
  try {
    response = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${destination.token}` }, body: JSON.stringify(body) });
  } catch {
    throw new Error("No pude hablar con JARVIS. ¿Tenés internet?");
  }
  if (response.status === 401) throw new Error("La clave de JARVIS ya no sirve. Creá otra en su página de la extensión.");
  if (response.status === 503) throw new Error("El asistente de JARVIS está apagado.");
  if (!response.ok) throw new Error("JARVIS no pudo contestar. Probá de nuevo.");
  return response.json();
}

async function capture(tab) {
  await chrome.tabs.sendMessage(tab.id, { type: "hide-panel" }).catch(() => undefined);
  await sleep(120);
  try {
    return await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 55 });
  } catch {
    return undefined;
  } finally {
    await chrome.tabs.sendMessage(tab.id, { type: "show-panel" }).catch(() => undefined);
  }
}

async function ask(tab, { question, history, withScreen }) {
  const page = await chrome.tabs.sendMessage(tab.id, { type: "page-info" });
  const screenshot = withScreen ? await capture(tab) : undefined;
  const { answer } = await jarvis("/api/extension/ask", { question, page, history, ...(screenshot ? { screenshot } : {}) });
  return answer;
}

function emit(tabId, event) {
  return chrome.tabs.sendMessage(tabId, { type: "agent-event", event }).catch(() => undefined);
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
    case "call-joined":
      await joinCall(tabId, message);
      return { ok: true };
    case "segments": {
      const call = (await readCalls())[tabId];
      if (call) await saveSegments(call.clientId, message.segments);
      return { ok: true };
    }
    case "call-left":
      await finishCall(tabId);
      return { ok: true };
    case "status": {
      const call = (await readCalls())[message.tabId];
      const segments = call ? (await getSegments(call.clientId)).length : 0;
      return { call: call ?? null, segments };
    }
    case "start-recording":
      return startRecording(message.tabId, message.streamId);
    case "stop-recording":
      await stopRecording(message.tabId);
      await badge(message.tabId, "REC?", "#b8860b");
      return { ok: true };
    case "finish-call":
      await finishCall(message.tabId);
      return { ok: true };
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
      return { ok: true };
    case "jarvis-ready": {
      const settings = await loadSettings();
      const destination = settings.destinations.jarvis;
      return { ready: Boolean(destination?.url && normalizeAddress(destination.url) && destination?.token) };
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

chrome.tabs.onRemoved.addListener((tabId) => {
  void finishCall(tabId);
});
