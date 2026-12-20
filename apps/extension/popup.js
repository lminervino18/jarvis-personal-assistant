import { listMeetings } from "./lib/store.js";

const $ = (id) => document.getElementById(id);
const send = (message) => chrome.runtime.sendMessage(message);

function html(target, strings) {
  target.replaceChildren(...strings);
}

function el(tag, text, className, onClick) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  if (onClick) node.addEventListener("click", onClick);
  return node;
}

async function render() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const { call, segments } = tab ? await send({ type: "status", tabId: tab.id }) : { call: null, segments: 0 };
  const box = $("meet");
  if (!call) {
    html(box, [el("p", "Cuando entres a una reunión de Meet, la transcribo sola. Acá vas a poder grabar el video.", "muted")]);
  } else {
    const nodes = [
      el("p", `Reunión ${call.code ?? ""}`),
      el("p", `${call.recording ? "Grabando video y " : ""}transcribiendo: ${segments} frases hasta ahora.`, "muted"),
    ];
    const record = el("button", call.recording ? "Detener la grabación" : "Empezar a grabar el video", call.recording ? "rec" : "", async () => {
      record.disabled = true;
      if (call.recording) await send({ type: "stop-recording", tabId: tab.id });
      else {
        const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
        const answer = await send({ type: "start-recording", tabId: tab.id, streamId });
        if (!answer?.ok) alert(answer?.error ?? "No pude empezar a grabar.");
        else if (answer.micMissing) alert("Grabo la reunión, pero sin tu micrófono: abrí las Opciones y tocá «Permitir micrófono».");
      }
      await render();
    });
    const finish = el("button", "Terminar y elegir dónde guardarla", "quiet", async () => {
      await send({ type: "finish-call", tabId: tab.id });
      window.close();
    });
    html(box, [...nodes, el("div", "", "actions"), ]);
    box.lastChild.append(record, finish);
  }
  const pending = (await listMeetings()).filter((meeting) => meeting.state === "pending");
  html($("pending"), pending.length === 0 ? [] : [el("h2", "Reuniones sin enviar"), ...pending.map((meeting) => el("button", `Enviar «${meeting.title || meeting.code || "reunión"}»`, "quiet", () => chrome.tabs.create({ url: chrome.runtime.getURL(`finish.html?id=${meeting.clientId}`) })))]);
}

$("panel").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) await chrome.tabs.sendMessage(tab.id, { type: "toggle-panel" }).catch(() => undefined);
  window.close();
});
$("options").addEventListener("click", () => chrome.runtime.openOptionsPage());
render();
