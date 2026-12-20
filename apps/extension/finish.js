import { UploadError, normalizeAddress, uploadMeeting } from "./lib/destinations.js";
import { DESTINATIONS, configured, loadSettings } from "./lib/settings.js";
import { chunksOf, deleteMeeting, getMeeting, getSegments, saveMeeting } from "./lib/store.js";

const $ = (id) => document.getElementById(id);
const id = new URLSearchParams(location.search).get("id");
const meeting = id ? await getMeeting(id) : undefined;

function minutes(item) {
  const end = item.endedAt ?? new Date().toISOString();
  return Math.max(1, Math.round((new Date(end) - new Date(item.startedAt)) / 60000));
}

if (!meeting) {
  $("summary").textContent = "Esta reunión ya no está acá (quizás ya la mandaste).";
  for (const node of ["send", "discard", "title"]) $(node).hidden = true;
  document.querySelector("label").hidden = true;
  document.querySelector("h2").hidden = true;
} else {
  const segments = await getSegments(meeting.clientId);
  const settings = await loadSettings();
  const options = configured(settings);
  const date = new Date(meeting.startedAt).toLocaleString("es-AR", { dateStyle: "long", timeStyle: "short" });
  $("summary").textContent = `${date} · ${minutes(meeting)} min · ${segments.length} frases${meeting.hasVideo ? " · con video" : " · sin video"}`;
  $("title").value = meeting.title || `Reunión ${new Date(meeting.startedAt).toLocaleDateString("es-AR")}${meeting.code ? ` (${meeting.code})` : ""}`;
  $("none").hidden = options.length > 0;
  $("send").disabled = options.length === 0;
  const sent = meeting.sent ?? {};
  for (const [name] of options) {
    const row = document.createElement("label");
    row.className = "dest";
    const box = Object.assign(document.createElement("input"), { type: "checkbox", checked: !sent[name], disabled: Boolean(sent[name]), value: name });
    row.append(box, document.createTextNode(` ${DESTINATIONS[name]?.label ?? name}${sent[name] ? " (ya enviada)" : ""}`));
    $("destinations").append(row);
  }

  $("discard").addEventListener("click", async () => {
    if (!confirm("¿Descartar la reunión? Se borra de este navegador y no queda en ningún lado.")) return;
    await deleteMeeting(meeting.clientId);
    location.href = "about:blank";
  });

  $("send").addEventListener("click", async () => {
    const chosen = [...document.querySelectorAll("#destinations input:checked")].map((box) => box.value);
    if (chosen.length === 0) return;
    $("send").disabled = true;
    $("discard").disabled = true;
    $("progress").hidden = false;
    const ready = { ...meeting, title: $("title").value.trim() || meeting.title, endedAt: meeting.endedAt ?? new Date().toISOString() };
    let failed = false;
    for (const name of chosen) {
      const destination = settings.destinations[name];
      const base = normalizeAddress(destination.url);
      if (!base) {
        $("status").textContent = `La dirección de ${DESTINATIONS[name].short} no es válida.`;
        failed = true;
        continue;
      }
      try {
        const result = await uploadMeeting({
          base,
          token: destination.token,
          meeting: ready,
          segments,
          pieces: chunksOf(meeting.clientId),
          onProgress: (text) => ($("status").textContent = `${DESTINATIONS[name].short}: ${text}…`),
        });
        meeting.sent = { ...(meeting.sent ?? {}), [name]: result.url };
        await saveMeeting({ ...ready, sent: meeting.sent });
        const link = Object.assign(document.createElement("a"), { href: result.url, target: "_blank", textContent: `Abrir en ${DESTINATIONS[name].short}` });
        link.style.display = "block";
        $("links").append(link);
      } catch (error) {
        failed = true;
        $("status").textContent = `${DESTINATIONS[name].short}: ${error instanceof UploadError ? error.message : "falló el envío."}`;
        $("status").className = "bad";
      }
    }
    $("progress").hidden = true;
    $("send").disabled = false;
    $("discard").disabled = false;
    if (failed) return;
    $("status").className = "ok";
    $("status").textContent = "Listo, la reunión quedó guardada.";
    await deleteMeeting(meeting.clientId);
    $("send").hidden = true;
    $("discard").hidden = true;
  });
}
