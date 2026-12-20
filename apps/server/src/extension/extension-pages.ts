import type { Meeting, Segment } from "./meeting-store.js";

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);

const STYLE = `
:root{color-scheme:dark}
body{margin:0;background:#070b12;color:#dbe7f5;font:16px/1.55 system-ui,sans-serif}
main{max-width:760px;margin:0 auto;padding:28px 20px 80px}
h1{font-size:24px;margin:0 0 4px;color:#7fd8ff}
h2{font-size:18px;margin:28px 0 8px}
a{color:#7fd8ff}
.muted{color:#8aa0b8;font-size:14px}
button,.button{background:#12324a;color:#dff4ff;border:1px solid #2b6a94;border-radius:10px;padding:10px 16px;font:inherit;cursor:pointer;text-decoration:none;display:inline-block}
button:hover,.button:hover{background:#18405e}
button.danger{background:#3a1620;border-color:#7a2c3d}
code,textarea{background:#0e1622;border:1px solid #1e2c40;border-radius:8px;padding:2px 6px}
textarea{width:100%;box-sizing:border-box;padding:10px;color:#dbe7f5;font:14px monospace}
ol li{margin:8px 0}
.card{background:#0c1420;border:1px solid #1b2a3f;border-radius:14px;padding:14px 16px;margin:10px 0;display:block;color:inherit;text-decoration:none}
.card:hover{border-color:#2b6a94}
.line{margin:10px 0}
.who{font-weight:600}
.tag{font-size:12px;margin-left:6px;opacity:.7}
video{width:100%;border-radius:12px;background:#000}
.warn{border-left:3px solid #e0a43a;padding-left:12px;color:#e8c98a}
`;

function shell(title: string, body: string): string {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>${body}</main><script src="/extension/page.js"></script></body></html>`;
}

export function installPage(origin: string, hasFiles: boolean): string {
  return shell(
    "JARVIS en Chrome",
    `<h1>JARVIS en Chrome</h1>
<p class="muted">Graba y transcribe tus reuniones de Meet, y te deja a JARVIS en cualquier página con Ctrl+J.</p>
<h2>Instalarla</h2>
<ol>
<li>${hasFiles ? '<a class="button" href="/extension/download.zip">Descargar la extensión</a>' : "La descarga no está disponible en este servidor."} Descomprimila en una carpeta que vaya a quedar ahí (Chrome la lee desde esa carpeta).</li>
<li>En Chrome abrí <code>chrome://extensions</code>, prendé «Modo de desarrollador» (arriba a la derecha) y tocá «Cargar descomprimida». Elegí la carpeta.</li>
<li>Fijá la extensión en la barra (el puzzle, y el alfiler). Abrí sus «Opciones».</li>
<li>En Opciones pegá la dirección y la clave de JARVIS (más abajo), y tocá «Permitir micrófono» una vez.</li>
<li>Atajos en <code>chrome://extensions/shortcuts</code>: Ctrl+J abre el panel (si Chrome lo guarda para Descargas, usá Alt+J) y Alt+Shift+R empieza a grabar.</li>
</ol>
<h2>La clave de JARVIS</h2>
<p class="muted">Crear una clave nueva anula la anterior. Se muestra una sola vez.</p>
<p><button id="make-key" type="button">Crear la clave</button></p>
<div id="key-box" hidden>
<p class="line">Dirección: <code id="key-origin">${escapeHtml(origin)}</code></p>
<p class="line">Clave:</p>
<textarea id="key-value" rows="3" readonly></textarea>
</div>
<h2>Juan</h2>
<p class="muted">Juan instala la misma extensión, pero con la dirección y la clave del workspace (las crea en «Reuniones» del workspace). Él no ve el panel de JARVIS.</p>
<h2>Después</h2>
<p><a href="/extension/reuniones">Ver las reuniones guardadas en JARVIS</a></p>`,
  );
}

export function installScript(): string {
  return `const text = (id) => document.getElementById(id);
const makeKey = text("make-key");
if (makeKey) {
  makeKey.addEventListener("click", async () => {
    makeKey.disabled = true;
    const response = await fetch("/api/extension/key", { method: "POST" });
    makeKey.disabled = false;
    if (!response.ok) { alert("No pude crear la clave. Entrá de nuevo a JARVIS."); return; }
    const { token } = await response.json();
    text("key-value").value = token;
    text("key-box").hidden = false;
    text("key-value").select();
  });
}
for (const button of document.querySelectorAll("[data-delete]")) {
  button.addEventListener("click", async () => {
    if (!confirm("¿Borrar esta reunión con su transcripción y su video?")) return;
    const response = await fetch("/api/extension/meetings/" + button.dataset.delete, { method: "DELETE" });
    if (response.ok) location.href = "/extension/reuniones";
  });
}
`;
}

const PALETTE = ["#7fd8ff", "#ffb86b", "#9be28f", "#f08fc0", "#c3a6ff", "#f2e27a", "#6fe0c9", "#ff8a80"];

function colorOf(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return PALETTE[hash % PALETTE.length]!;
}

const DATE = new Intl.DateTimeFormat("es-AR", { dateStyle: "long", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires" });
const DAY = new Intl.DateTimeFormat("es-AR", { dateStyle: "long", timeZone: "America/Argentina/Buenos_Aires" });

function minutes(meeting: Meeting): number {
  return Math.max(1, Math.round((new Date(meeting.endedAt).getTime() - new Date(meeting.startedAt).getTime()) / 60_000));
}

export function meetingsPage(meetings: readonly Meeting[]): string {
  const rows = meetings
    .map(
      (meeting) =>
        `<a class="card" href="/extension/reuniones/${meeting.id}"><strong>${escapeHtml(meeting.title)}</strong><br><span class="muted">${escapeHtml(DATE.format(new Date(meeting.startedAt)))} · ${minutes(meeting)} min${meeting.hasVideo && !meeting.videoDeleted ? " · con video" : ""}</span></a>`,
    )
    .join("");
  return shell(
    "Reuniones",
    `<h1>Reuniones</h1><p class="muted"><a href="/extension">JARVIS en Chrome</a></p>${rows || '<p class="muted">Todavía no hay reuniones guardadas en JARVIS.</p>'}`,
  );
}

export function meetingPage(meeting: Meeting, segments: readonly Segment[], hasVideoFile: boolean): string {
  const lines = segments
    .map((segment) => `<p class="line"><span class="who" style="color:${colorOf(segment.speaker)}">${escapeHtml(segment.speaker)}</span> <span class="muted">${escapeHtml(new Date(segment.at).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Argentina/Buenos_Aires" }))}</span><br>${escapeHtml(segment.text)}</p>`)
    .join("");
  const video = hasVideoFile
    ? `<video controls preload="metadata" src="/extension/reuniones/${meeting.id}/video"></video><p class="warn">El video se borra el ${escapeHtml(DAY.format(new Date(meeting.videoExpiresAt ?? meeting.endedAt)))}. La transcripción queda.</p>`
    : meeting.videoDeleted
      ? '<p class="muted">El video ya se borró a la semana. La transcripción queda.</p>'
      : "";
  return shell(
    meeting.title,
    `<p class="muted"><a href="/extension/reuniones">← Reuniones</a></p><h1>${escapeHtml(meeting.title)}</h1><p class="muted">${escapeHtml(DATE.format(new Date(meeting.startedAt)))} · ${minutes(meeting)} min</p>${video}<h2>Transcripción</h2>${lines || '<p class="muted">No quedó transcripción.</p>'}<p><button class="danger" type="button" data-delete="${meeting.id}">Borrar la reunión</button></p>`,
  );
}
