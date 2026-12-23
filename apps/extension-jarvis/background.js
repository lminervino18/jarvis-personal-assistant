import { updateAvailable } from "./lib/update.js";
import { MAX_STEPS, describeAction, isHttpUrl, isRepeating } from "./lib/actions.js";
import { emptyThread, shouldCapture, withMessage, withStatus } from "./lib/chat.js";
import { plainSpeech } from "./lib/jarvis.js";
import { jarvisTarget, loadSettings } from "./lib/settings.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new Error("No pude hablar con JARVIS. ¿Tenés internet?", { cause: error });
  }
  if (response.status === 401) throw new Error("La clave de JARVIS ya no sirve. Creá otra en la página /extension de JARVIS.");
  if (response.status === 503) throw new Error(off);
  if (response.status === 413) throw new Error("Eso es demasiado largo. Probá con algo más corto.");
  if (response.status === 429) throw new Error("Muchas consultas seguidas. Esperá un minuto.");
  if (response.status === 400) throw new Error("JARVIS no entendió ese pedido. Probá de otra forma.");
  if (!response.ok) throw new Error("JARVIS no pudo contestar. Probá de nuevo.");
  return response;
}

async function jarvis(path, body, signal) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await jarvisFetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
      return await response.json();
    } catch (error) {
      if (signal?.aborted || attempt >= 1 || !(error instanceof Error) || !/No pude hablar/.test(error.message)) throw error;
      await sleep(1500 * (attempt + 1));
    }
  }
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


const WIDGET_FILES = ["content/agent.js", "content/widget.js"];
const GROUP_TITLE = "JARVIS";
const PAGE_RETRIES = 6;
let run = null;
let threadWrites = Promise.resolve();

function editThread(change) {
  threadWrites = threadWrites
    .then(async () => {
      const { thread } = await chrome.storage.session.get("thread");
      await chrome.storage.session.set({ thread: change(thread ?? emptyThread()) });
    })
    .catch(() => undefined);
  return threadWrites;
}

const say = (role, text) => editThread((thread) => withMessage(thread, role, text));
const status = (phase, label = "") => editThread((thread) => withStatus(thread, phase, label));
const failure = (error) => (error instanceof Error ? error.message : "Algo falló.");

async function widgetPrefs() {
  const { widget } = await chrome.storage.local.get("widget");
  return { call: Boolean(widget?.prefs?.call) };
}

function forward(tabId, message) {
  if (tabId == null) return Promise.resolve();
  return chrome.tabs.sendMessage(tabId, message).catch(() => undefined);
}

async function waitForTab(tabId) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || tab.status === "complete") return;
    await sleep(500);
  }
}

async function inject(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: WIDGET_FILES });
    return true;
  } catch {
    return false;
  }
}

async function readPage(tab, withText) {
  const restricted = { url: tab.url ?? "", title: tab.title ?? "", text: "", selection: "", elements: [], restricted: true };
  if (!isHttpUrl(tab.url ?? "")) return restricted;
  let injected = false;
  for (let attempt = 0; attempt < PAGE_RETRIES; attempt += 1) {
    try {
      return { ...(await chrome.tabs.sendMessage(tab.id, { type: "snapshot", withText })), restricted: false };
    } catch {
      if (!injected && attempt >= 1) {
        injected = true;
        if (!(await inject(tab.id))) return restricted;
      }
      await sleep(400);
    }
  }
  return restricted;
}

async function capture(tab) {
  try {
    return await shrink(await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 60 }));
  } catch {
    return undefined;
  }
}

async function mark(tabId, on, label) {
  await forward(tabId, { type: "mark", on, label });
}

async function groupTab(current, tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.groupId !== chrome.tabs.TAB_GROUP_ID_NONE) return;
    const known = current.groups.get(tab.windowId);
    const groupId = await chrome.tabs.group(known ? { tabIds: [tabId], groupId: known } : { tabIds: [tabId], createProperties: { windowId: tab.windowId } });
    current.groups.set(tab.windowId, groupId);
    current.grouped.add(tabId);
    if (!known) await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: "cyan", collapsed: false });
  } catch {
    return;
  }
}

async function release(current) {
  for (const tabId of current.tabs) await mark(tabId, false);
  const grouped = [...current.grouped];
  if (grouped.length) await chrome.tabs.ungroup(grouped).catch(() => undefined);
}

async function track(current, tabId) {
  if (!current.tabs.includes(tabId)) current.tabs.push(tabId);
  await groupTab(current, tabId);
}

function listTabs(current, tabs) {
  return current.tabs.map((id, n) => {
    const tab = tabs.get(id);
    return { n, title: (tab?.title ?? "").slice(0, 200), url: (tab?.url ?? "").slice(0, 500), current: id === current.tab };
  });
}

async function perform(current, action, label) {
  if (action.type === "wait") {
    await sleep(1500);
    return "listo";
  }
  if (action.type === "goto") {
    if (!isHttpUrl(action.url)) return "dirección no válida";
    await chrome.tabs.update(current.tab, { url: action.url });
    await sleep(700);
    await waitForTab(current.tab);
    return "abierta";
  }
  if (action.type === "open") {
    if (!isHttpUrl(action.url)) return "dirección no válida";
    if (current.tabs.length >= 20) return "ya hay demasiadas pestañas abiertas";
    const tab = await chrome.tabs.create({ url: action.url, active: false, openerTabId: current.tab });
    await track(current, tab.id);
    current.tab = tab.id;
    await sleep(500);
    await waitForTab(tab.id);
    return "abierta en otra pestaña";
  }
  if (action.type === "switch") {
    const target = current.tabs[action.n];
    if (target == null) return "esa pestaña no existe";
    current.tab = target;
    return "listo";
  }
  if (action.type === "back") {
    await chrome.tabs.goBack(current.tab).catch(() => undefined);
    await sleep(600);
    await waitForTab(current.tab);
    return "listo";
  }
  const result = await chrome.tabs.sendMessage(current.tab, { type: "perform", action, label }).catch(() => undefined);
  await sleep(700);
  await waitForTab(current.tab);
  return result?.result ?? "no pude hacerlo en esa página";
}

async function finish(origin, text, { spoken }) {
  await narration;
  await editThread((thread) => withStatus(withMessage({ ...thread, messages: thread.messages.filter((m) => m.role !== "step") }, "jarvis", text), "idle"));
  const prefs = await widgetPrefs();
  if (text && (spoken || prefs.voice)) {
    await status("speaking", "Hablando");
    try {
      await speak(origin, text);
    } catch {
      await status("idle");
    }
  }
}

const clip = (text, max) => String(text ?? "").slice(0, max);

async function endRun(current) {
  await release(current);
  if (run === current) run = null;
  current.finish();
}

let narration = Promise.resolve();
let narrating = 0;
const playWaiters = [];

function narrate(tabId, text) {
  if (!text || narrating >= 2) return;
  narrating += 1;
  narration = narration
    .then(async () => {
      const ended = new Promise((resolve) => {
        playWaiters.push(resolve);
        setTimeout(resolve, 20_000);
      });
      await speak(tabId, text);
      await ended;
    })
    .catch(() => undefined)
    .finally(() => {
      narrating -= 1;
    });
}

async function converse(origin, text, { spoken, screen }) {
  while (run) {
    if (!run.stop) {
      run.notes.push(text);
      await say("user", text);
      return;
    }
    await run.finished;
  }
  let resolveRun;
  const current = { tabs: [], tab: origin.id, groups: new Map(), grouped: new Set(), notes: [], stop: false, controller: new AbortController(), finished: new Promise((resolve) => (resolveRun = resolve)), finish: () => resolveRun() };
  run = current;
  const { id, fresh } = await quickSession({ touch: true });
  const call = Boolean((await widgetPrefs()).call);
  const stored = (await chrome.storage.session.get("pending")).pending;
  const goalBase = stored && !fresh ? `${stored.goal}\n\nLo que te pregunté: ${stored.question}\nLa respuesta de Lorenzo: ${text}` : text;
  const ownerBase = stored && !fresh ? `${stored.owner ?? stored.goal}\n${text}` : text;
  await chrome.storage.session.remove("pending");
  if (fresh) await editThread((thread) => ({ ...emptyThread(), id, messages: [], status: thread.status }));
  await editThread((thread) => ({ ...thread, id }));
  await say("user", text);

  await track(current, origin.id);
  const steps = [];
  const keys = [];
  let lastUrl = null;
  let failed = false;
  let answer = null;
  try {
    for (let index = 0; index < MAX_STEPS && !current.stop; index += 1) {
      const tab = await chrome.tabs.get(current.tab).catch(() => null);
      if (!tab) {
        current.tabs = current.tabs.filter((id) => id !== current.tab);
        if (!current.tabs.length) throw new Error("Se cerró la pestaña donde estaba trabajando.");
        current.tab = current.tabs[0];
        continue;
      }
      await status("working", index === 0 ? "Mirando la página…" : "Pensando el próximo paso…");
      await mark(tab.id, true);
      const page = await readPage(tab, index === 0 || tab.url !== lastUrl);
      lastUrl = tab.url;
      const tabsById = new Map(await Promise.all(current.tabs.map(async (id) => [id, await chrome.tabs.get(id).catch(() => null)])));
      const wanted = shouldCapture({ step: index, active: Boolean(tab.active), wantScreen: screen, previousFailed: failed, elements: page.elements.length });
      const screenshot = wanted ? await capture(tab) : undefined;
      const goal = current.notes.length ? `${goalBase}\n\nLorenzo agregó mientras trabajabas: ${current.notes.join(" / ")}` : goalBase;
      const owner = current.notes.length ? `${ownerBase}\n${current.notes.join("\n")}` : ownerBase;
      const reply = await jarvis("/api/extension/agent", { goal: clip(goal, 4000), owner: clip(owner, 4000), call, session: id, page: { ...page, url: clip(page.url, 2000), title: clip(page.title, 300) }, tabs: listTabs(current, tabsById), steps, ...(screenshot ? { screenshot } : {}) }, current.controller.signal);
      if (current.stop) break;
      const { action } = reply;
      if (action.type === "done") {
        answer = reply.say || "Listo.";
        break;
      }
      if (action.type === "ask") {
        await chrome.storage.session.set({ pending: { goal: clip(goalBase, 3000), owner: clip(ownerBase, 3000), question: clip(action.question, 500) } });
        answer = action.question;
        break;
      }
      const label = reply.say || describeAction(action);
      if (call && reply.say) narrate(origin.id, reply.say);
      await say("step", label);
      await status("working", label);
      const result = await perform(current, action, label);
      failed = /no pude|ya no está|no existe|no válida|no escribo/.test(result);
      steps.push({ say: clip(reply.say, 500), action: clip(describeAction(action), 400), result: clip(result, 300) });
      keys.push(JSON.stringify(action));
      if (isRepeating(keys)) {
        answer = "Me quedé dando vueltas con lo mismo y frené. Decime cómo seguimos.";
        break;
      }
    }
    if (answer == null && !current.stop) answer = "Llegué al tope de pasos de seguridad. Decime si sigo.";
  } catch (error) {
    if (!current.stop) {
      await endRun(current);
      await editThread((thread) => withStatus({ ...thread, messages: thread.messages.filter((m) => m.role !== "step") }, "idle"));
      await say("error", failure(error));
      return;
    }
  }
  await endRun(current);
  await quickSession({ touch: true });
  if (current.stop) {
    await editThread((thread) => withStatus({ ...thread, messages: thread.messages.filter((m) => m.role !== "step") }, "idle"));
    await say("jarvis", "Frenado.");
    return;
  }
  await finish(origin.id, answer, { spoken });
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


async function startNew() {
  if (run) {
    run.stop = true;
    run.controller.abort();
  }
  await chrome.storage.session.remove(["pending", "quick"]);
  await stopSound({ recording: true });
  await chrome.storage.session.set({ thread: emptyThread() });
}

async function onMessage(message, sender) {
  const tabId = sender.tab?.id;
  switch (message.type) {
    case "update":
      return { update: await updateAvailable("jarvis") };
    case "chat-send": {
      const text = String(message.text ?? "").trim().slice(0, 3000);
      if (!text || !sender.tab) return { ok: true };
      void converse(sender.tab, text, { spoken: Boolean(message.spoken), screen: message.screen !== false }).catch((error) => say("error", failure(error)));
      return { ok: true };
    }
    case "chat-error":
      await say("error", String(message.text ?? "Algo falló.").slice(0, 300));
      await status("idle");
      return { ok: true };
    case "chat-stop":
      if (run) {
        run.stop = true;
        run.controller.abort();
      }
      await stopSound({ recording: false });
      await status("idle");
      return { ok: true };
    case "chat-new":
      await startNew();
      return { ok: true };
    case "widget-close": {
      const { widget } = await chrome.storage.local.get("widget");
      if (widget?.open) await closeWidget(widget);
      return { ok: true };
    }
    case "voice-start":
      return voiceStart(tabId);
    case "voice-stop":
      return voiceStop();
    case "voice-cancel":
      return stopSound({ recording: true });
    case "play-stop":
      await stopSound({ recording: false });
      if ((await chrome.storage.session.get("thread")).thread?.status.phase === "speaking") await status("idle");
      return { ok: true };
    case "voice-level": {
      const tabs = await tabsInUse();
      await forward(message.source === "input" ? tabs.voice : tabs.play, message);
      return undefined;
    }
    case "voice-auto-stop":
      await forward((await tabsInUse()).voice, { type: "voice-auto-stop" });
      return undefined;
    case "call-start": {
      const { selfName } = await loadSettings();
      try {
        await status("speaking", "Hablando");
        await speak(tabId, selfName ? `Hola, ${selfName}. Te escucho.` : "Hola. Te escucho.");
      } catch (error) {
        await status("idle");
        return { error: error instanceof Error && error.message.includes("voz") ? "La llamada necesita una voz y ahora no hay ninguna disponible en JARVIS." : failure(error) };
      }
      return { ok: true };
    }
    case "play-ended": {
      const tabs = await tabsInUse();
      await useTab("play", null);
      if ((await chrome.storage.session.get("thread")).thread?.status.phase === "speaking") await status("idle");
      await forward(tabs.play, { type: "play-ended" });
      await closeOffscreenIfIdle();
      playWaiters.shift()?.();
      return undefined;
    }
    default:
      return undefined;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target === "offscreen") return false;
  onMessage(message, sender).then(sendResponse, (error) => sendResponse({ error: failure(error) }));
  return true;
});

const REFUSAL_MS = 4000;

async function reachWidget(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "widget-ping" });
    return true;
  } catch {
    return false;
  }
}

async function refuseWidget(tabId) {
  await chrome.action.setBadgeBackgroundColor({ tabId, color: "#c0392b" });
  await chrome.action.setBadgeText({ tabId, text: "!" });
  await chrome.action.setTitle({ tabId, title: "JARVIS no puede abrirse en esta página: Chrome no deja a las extensiones entrar acá (probá en otra pestaña)." });
  setTimeout(() => {
    void chrome.action.setBadgeText({ tabId, text: "" }).catch(() => undefined);
    void chrome.action.setTitle({ tabId, title: "JARVIS (Alt+J)" }).catch(() => undefined);
  }, REFUSAL_MS);
}

async function reachable(tabId) {
  if (await reachWidget(tabId)) return true;
  if (!(await inject(tabId))) return false;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await sleep(150);
    if (await reachWidget(tabId)) return true;
  }
  return false;
}

async function closeWidget(widget) {
  if (widget.prefs?.call) {
    if (run) {
      run.stop = true;
      run.controller.abort();
    }
    await status("idle");
  }
  await stopSound({ recording: true });
  if ((await chrome.storage.session.get("thread")).thread?.status.phase === "speaking") await status("idle");
  await chrome.storage.local.set({ widget: { ...widget, open: false, prefs: { call: false } } });
}

async function toggleWidget(tab) {
  if (!tab?.id) return;
  const { widget } = await chrome.storage.local.get("widget");
  if (widget?.open) return closeWidget(widget);
  if (!(await reachable(tab.id))) {
    await refuseWidget(tab.id);
    return;
  }
  await chrome.storage.local.set({ widget: { ...(widget ?? {}), open: true } });
  const settings = await loadSettings();
  if ((await widgetPrefs()).call || settings.listenOnOpen === false || !jarvisTarget(settings)) return;
  await sleep(250);
  await forward(tab.id, { type: "listen-now" });
}

chrome.action.onClicked.addListener(toggleWidget);

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "toggle-panel") return;
  const [active] = tab?.id ? [tab] : await chrome.tabs.query({ active: true, currentWindow: true });
  await toggleWidget(active);
});

chrome.tabs.onCreated.addListener((tab) => {
  if (run && tab.openerTabId != null && run.tabs.includes(tab.openerTabId) && run.tabs.length < 20) void track(run, tab.id);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (run) run.tabs = run.tabs.filter((id) => id !== tabId);
  void releaseTab(tabId);
});

async function releaseTab(tabId) {
  const tabs = await tabsInUse();
  if (tabs.voice === tabId || tabs.play === tabId) await stopSound({ recording: tabs.voice === tabId });
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "loading") void releaseTab(tabId);
});

chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" }).catch(() => undefined);

chrome.runtime.onStartup.addListener(() => {
  void chrome.storage.local.get("widget").then(({ widget }) => widget?.prefs?.call && chrome.storage.local.set({ widget: { ...widget, prefs: { call: false } } }));
});
