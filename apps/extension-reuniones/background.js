import { deleteMeeting, getMeeting, getSegments, saveMeeting, saveSegments } from "./lib/store.js";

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
  if (command === "toggle-recording") await toggleRecording(tab).catch(() => undefined);
});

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
