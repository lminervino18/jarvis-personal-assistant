const LEVEL_EVERY_MS = 60;
const SPEECH_LEVEL = 0.06;
const SILENCE_MS = 1400;
const NO_SPEECH_MS = 8000;
const MAX_VOICE_MS = 60_000;
const ORPHAN_MS = 5000;

let voice = null;
let player = null;

const tell = (message) => chrome.runtime.sendMessage(message).catch(() => undefined);

function level(analyser, buffer) {
  analyser.getByteTimeDomainData(buffer);
  let sum = 0;
  for (const value of buffer) {
    const centered = (value - 128) / 128;
    sum += centered * centered;
  }
  return Math.min(1, Math.sqrt(sum / buffer.length) * 4.5);
}

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function voiceStart() {
  if (voice) return { ok: true };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    return { ok: false, error: "mic" };
  }
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  context.createMediaStreamSource(stream).connect(analyser);
  const mimeType = "audio/webm;codecs=opus";
  const recorder = new MediaRecorder(stream, MediaRecorder.isTypeSupported(mimeType) ? { mimeType } : undefined);
  const chunks = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  recorder.start(250);
  const buffer = new Uint8Array(analyser.fftSize);
  const startedAt = Date.now();
  let heard = false;
  let quietSince = 0;
  let ended = false;
  const timer = setInterval(() => {
    const value = level(analyser, buffer);
    tell({ type: "voice-level", source: "input", value });
    const now = Date.now();
    if (value > SPEECH_LEVEL) {
      heard = true;
      quietSince = 0;
    } else if (heard && !quietSince) {
      quietSince = now;
    }
    const silent = heard && quietSince && now - quietSince > SILENCE_MS;
    const nothing = !heard && now - startedAt > NO_SPEECH_MS;
    if (!ended && (silent || nothing || now - startedAt > MAX_VOICE_MS)) {
      ended = true;
      tell({ type: "voice-auto-stop" });
      setTimeout(() => {
        if (voice?.timer === timer) void voiceCancel();
      }, ORPHAN_MS);
    }
  }, LEVEL_EVERY_MS);
  voice = { recorder, stream, context, chunks, timer };
  return { ok: true };
}

async function voiceFinish() {
  if (!voice) return null;
  const { recorder, stream, context, chunks, timer } = voice;
  voice = null;
  clearInterval(timer);
  if (recorder.state !== "inactive") {
    await new Promise((resolve) => {
      recorder.onstop = resolve;
      recorder.stop();
    });
  }
  stream.getTracks().forEach((track) => track.stop());
  await context.close().catch(() => undefined);
  return new Blob(chunks, { type: "audio/webm" });
}

async function voiceStop() {
  const blob = await voiceFinish();
  if (!blob || blob.size === 0) return { ok: false, error: "empty" };
  return { ok: true, audio: await toBase64(blob) };
}

async function voiceCancel() {
  await voiceFinish();
  return { ok: true };
}

function playStop() {
  if (!player) return { ok: true };
  const { context, source, timer } = player;
  player = null;
  clearInterval(timer);
  source.onended = null;
  try {
    source.stop();
  } catch {
    return { ok: true };
  } finally {
    context.close().catch(() => undefined);
  }
  return { ok: true };
}

async function play({ audio }) {
  playStop();
  const bytes = Uint8Array.from(atob(audio), (char) => char.charCodeAt(0));
  const context = new AudioContext();
  await context.resume();
  let buffer;
  try {
    buffer = await context.decodeAudioData(bytes.buffer);
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }
  const source = context.createBufferSource();
  source.buffer = buffer;
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  analyser.connect(context.destination);
  const data = new Uint8Array(analyser.fftSize);
  const timer = setInterval(() => tell({ type: "voice-level", source: "output", value: level(analyser, data) }), LEVEL_EVERY_MS);
  player = { context, source, timer };
  source.onended = () => {
    playStop();
    tell({ type: "play-ended" });
  };
  source.start();
  return { ok: true };
}

const handlers = { "voice-start": voiceStart, "voice-stop": voiceStop, "voice-cancel": voiceCancel, play, "play-stop": playStop };

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const run = message.target === "offscreen" ? handlers[message.type] : undefined;
  if (!run) return false;
  Promise.resolve(run(message)).then(sendResponse, () => sendResponse({ ok: false, error: "Falló el audio." }));
  return true;
});
