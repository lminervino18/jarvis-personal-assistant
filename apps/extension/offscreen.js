import { saveChunk } from "./lib/store.js";

const TIMESLICE_MS = 10_000;
const MIME_TYPES = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];

let session = null;

async function microphone() {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    return null;
  }
}

async function start({ streamId, clientId }) {
  if (session) return { ok: true };
  let tab;
  try {
    tab = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
      video: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId, maxWidth: 1920, maxHeight: 1080, maxFrameRate: 15 } },
    });
  } catch {
    return { ok: false, error: "Chrome no me dejó capturar la pestaña. Tocá el ícono de la extensión estando en la reunión." };
  }
  const mic = await microphone();
  const context = new AudioContext();
  const mixed = context.createMediaStreamDestination();
  const heard = context.createMediaStreamSource(new MediaStream(tab.getAudioTracks()));
  heard.connect(mixed);
  heard.connect(context.destination);
  if (mic) context.createMediaStreamSource(mic).connect(mixed);
  const stream = new MediaStream([...tab.getVideoTracks(), ...mixed.stream.getAudioTracks()]);
  const mimeType = MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 1_200_000, audioBitsPerSecond: 96_000 });
  let n = 0;
  const writes = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) writes.push(saveChunk(clientId, n++, event.data));
  };
  recorder.start(TIMESLICE_MS);
  session = { recorder, tab, mic, context, writes };
  return { ok: true, micMissing: !mic };
}

async function stop() {
  if (!session) return { ok: true };
  const { recorder, tab, mic, context, writes } = session;
  session = null;
  try {
    if (recorder.state !== "inactive") {
      await new Promise((resolve) => {
        recorder.onstop = resolve;
        recorder.stop();
      });
    }
    await Promise.all(writes);
  } finally {
    for (const stream of [tab, mic]) stream?.getTracks().forEach((track) => track.stop());
    await context.close().catch(() => undefined);
  }
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.target !== "offscreen") return false;
  const run = message.type === "start" ? start(message) : stop();
  run.then(sendResponse, () => sendResponse({ ok: false, error: "Falló la grabación." }));
  return true;
});
