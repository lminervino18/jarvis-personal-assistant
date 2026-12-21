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
.steps{counter-reset:step;list-style:none;padding:0}
.steps>li{counter-increment:step;position:relative;background:#0c1420;border:1px solid #1b2a3f;border-radius:14px;padding:14px 16px 14px 56px;margin:12px 0}
.steps>li::before{content:counter(step);position:absolute;left:14px;top:14px;width:28px;height:28px;border-radius:50%;background:#12324a;border:1px solid #2b6a94;color:#7fd8ff;font-weight:700;display:flex;align-items:center;justify-content:center}
.steps b{color:#fff}
.hero{background:linear-gradient(135deg,#0c1d30,#0a1220);border:1px solid #1b2a3f;border-radius:16px;padding:18px 20px;margin:14px 0}
.tabs{display:flex;gap:10px;flex-wrap:wrap;margin:12px 0}
.warn{border-left:3px solid #e0a43a;padding-left:12px;color:#e8c98a}
`;

function shell(title: string, body: string, withScript = true): string {
  const script = withScript ? '<script src="/extension/page.js"></script>' : "";
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>${body}</main>${script}</body></html>`;
}

function keyBlock(kind: string, origin: string): string {
  return `<p><button data-key="${kind}" type="button">Crear la clave</button></p>
<div id="box-${kind}" hidden>
<p class="line">Dirección: <code>${escapeHtml(origin)}</code></p>
<p class="line">Clave:</p>
<textarea id="value-${kind}" rows="3" readonly></textarea>
</div>`;
}

export function installPage(origin: string, hasFiles: boolean): string {
  const download = (kind: string, label: string) =>
    hasFiles ? `<a class="button" href="/extension/zip/${kind}">${label}</a>` : "La descarga no está disponible en este servidor.";
  return shell(
    "JARVIS en Chrome",
    `<h1>JARVIS en Chrome</h1>
<p class="muted">Son dos extensiones separadas que conviven en tu Chrome: <b>JARVIS</b> (para vos) y <b>Grabador de reuniones</b> (la que también le podés pasar a Juan).</p>
<p><a class="button" href="/extension/guia">Abrir la guía paso a paso</a> <a class="button" href="/extension/guia/grabador">Guía para Juan</a></p>
<h2>Cómo se instala cada una</h2>
<ol>
<li>Descargá el zip y descomprimilo en una carpeta que vaya a quedar ahí (Chrome la lee desde esa carpeta). Una carpeta por extensión.</li>
<li>En Chrome abrí <code>chrome://extensions</code>, prendé «Modo de desarrollador» (arriba a la derecha) y tocá «Cargar descomprimida». Elegí la carpeta.</li>
<li>Fijá la extensión en la barra (el puzzle, y el alfiler) y abrí sus «Opciones» para pegar la dirección y la clave de abajo y tocar «Permitir micrófono» una vez.</li>
<li>Atajos en <code>chrome://extensions/shortcuts</code>: Alt+J abre JARVIS (Ctrl+J no se puede: Chrome lo usa para las descargas; el atajo se cambia ahí o en las Opciones de JARVIS) y Alt+Shift+R empieza a grabar la reunión.</li>
</ol>
<h2>JARVIS</h2>
<p class="muted">Alt+J abre un panel sobre cualquier página: le preguntás, le hablás, te contesta con su voz y puede hacer cosas en la página. Es solo para vos.</p>
<p>${download("jarvis", "Descargar JARVIS")}</p>
${keyBlock("jarvis", origin)}
<h2>Grabador de reuniones</h2>
<p class="muted">Transcribe y graba tus reuniones de Meet y, al terminar, te pregunta adónde guardarlas. Su clave de JARVIS es para guardar las reuniones acá. Juan usa esta misma extensión, sin la clave de JARVIS, solo con la del workspace: pasale el zip.</p>
<p>${download("reuniones", "Descargar el Grabador de reuniones")}</p>
${keyBlock("reuniones", origin)}
<h2>Después</h2>
<p><a href="/extension/reuniones">Ver las reuniones guardadas en JARVIS</a></p>`,
  );
}

function guideSteps(extension: string, folder: string, settings: string, shortcut: string): string {
  return `<ol class="steps">
<li><b>Descomprimí el zip de ${extension}</b> en una carpeta fija, por ejemplo <code>${folder}</code> dentro de Documentos. Chrome la lee desde ahí, así que no la borres ni la muevas después.</li>
<li><b>Abrí <code>chrome://extensions</code></b> en Chrome (pegalo en la barra de direcciones) y prendé <b>Modo de desarrollador</b>, arriba a la derecha.</li>
<li><b>Tocá «Cargar descomprimida»</b> y elegí la carpeta del paso 1. ${extension} aparece en la lista.</li>
<li><b>Fijala en la barra:</b> el ícono del puzzle, y el alfiler al lado de ${extension}.</li>
<li><b>Abrí sus Opciones</b> (clic derecho en el ícono, «Opciones») y completá: ${settings}</li>
<li><b>Tocá «Permitir micrófono»</b> una sola vez y aceptá el aviso de Chrome. Después tocá <b>Guardar</b>.</li>
<li>${shortcut}</li>
</ol>`;
}

/** The step-by-step guide; `origin` makes its links absolute when it is published as a page on another domain. */
export function guideHtml(kind: "owner" | "recorder", hasFiles: boolean, origin = ""): string {
  const zip = (target: string, label: string) =>
    hasFiles ? `<a class="button" href="${origin}/extension/zip/${target}" download>${label}</a>` : `<span class="muted">La descarga no está disponible en este servidor.</span>`;
  const recorderUse = `<h2>Cómo se usa</h2>
<ol class="steps">
<li><b>Entrá a la reunión en Meet.</b> La extensión detecta la llamada y te avisa; si no empieza sola, tocá el ícono o usá <code>Alt+Shift+R</code>.</li>
<li><b>Chrome te pide compartir la pestaña</b> la primera vez en cada reunión: aceptá. Así se graba el video con las caras y las pantallas compartidas, y se transcribe quién habla.</li>
<li><b>Al terminar</b> se abre una pantalla: poné el título y elegí adónde va la reunión. Tocá <b>Guardar</b> y listo; el video queda una semana y la transcripción queda siempre.</li>
</ol>
<p class="warn">Avisá a quienes participan que la reunión se graba, sobre todo si es un cliente.</p>`;
  if (kind === "recorder") {
    return shell(
      "Instalar el Grabador de reuniones",
      `<h1>Grabador de reuniones</h1>
<p class="muted">Graba y transcribe tus reuniones de Google Meet y las manda al workspace de Lorenzo + Juan.</p>
<div class="hero"><p style="margin:0 0 10px">Descargá la extensión y seguí los pasos:</p>${zip("reuniones", "Descargar el zip")}</div>
<h2>Instalación (5 minutos)</h2>
${guideSteps(
  "el Grabador",
  "Grabador",
  "<b>Tu nombre</b> (cómo salís en las transcripciones), y en «Lorenzo + Juan (el workspace)» la <b>Dirección</b> <code>https://workspace.lminervino18.com</code> y tu <b>Clave</b>, que sacás en el workspace, sección «Reuniones», botón «Conectar el Grabador de reuniones de Chrome». Dejá vacío el cuadro de JARVIS. Tocá «Probar» para confirmar.",
  "<b>Listo.</b> Para grabar, mirá más abajo.",
)}
${recorderUse}`,
      origin === "",
    );
  }
  return shell(
    "Guía de instalación",
    `<h1>Guía de instalación</h1>
<p class="muted">Dos extensiones que conviven en tu Chrome. Cada una con su zip, su carpeta y su clave.</p>
<div class="tabs"><a class="button" href="#jarvis">JARVIS</a><a class="button" href="#grabador">Grabador de reuniones</a><a class="button" href="${origin}/extension/guia/grabador">Guía para Juan</a></div>
<h2 id="jarvis">1 · JARVIS (solo para vos)</h2>
<div class="hero"><p style="margin:0 0 10px">Primero descargá el zip y creá su clave en <a href="${origin}/extension">la página de la extensión</a>:</p>${zip("jarvis", "Descargar JARVIS")}</div>
${guideSteps(
  "JARVIS",
  "JARVIS",
  "tu <b>nombre</b>, la <b>Dirección</b> de JARVIS y la <b>Clave</b> de JARVIS (las creás en la página de la extensión). Tocá «Probar».",
  "<b>Usalo:</b> <code>Alt+J</code> abre el panel sobre cualquier pestaña (Ctrl+J no se puede: Chrome lo usa para las descargas; cambialo cuando quieras en <code>chrome://extensions/shortcuts</code> o en las Opciones de JARVIS). En páginas internas de Chrome, como la de extensiones, Chrome no deja que se abra. Preguntale con texto o con el micrófono; con «Voz» prendida te contesta hablando, y en «Hacer» maneja la página por vos.",
)}
<h2 id="grabador">2 · Grabador de reuniones</h2>
<div class="hero"><p style="margin:0 0 10px">Es la que también le pasás a Juan (su guía está en <a href="${origin}/extension/guia/grabador">esta página</a>).</p>${zip("reuniones", "Descargar el Grabador")}</div>
${guideSteps(
  "el Grabador",
  "Grabador",
  "tu <b>nombre</b>; en «JARVIS» la <b>Dirección</b> y la <b>Clave</b>, que es la de reuniones (otra clave distinta de la de JARVIS, que también creás en la página de la extensión); y en «Lorenzo + Juan» la dirección del workspace y su clave. Tocá «Probar» en cada una.",
  "<b>Listo.</b> Para grabar, mirá más abajo.",
)}
${recorderUse}
<h2>Si algo no anda</h2>
<ul><li>«No se puede cargar»: elegiste la carpeta de arriba; tiene que ser la que contiene <code>manifest.json</code>.</li><li>Después de actualizar una extensión: en <code>chrome://extensions</code> tocá el botón de recargar de esa extensión.</li><li>Si el micrófono no graba: Opciones, «Permitir micrófono» otra vez.</li></ul>`,
    origin === "",
  );
}

export function installScript(): string {
  return `const text = (id) => document.getElementById(id);
for (const button of document.querySelectorAll("[data-key]")) {
  button.addEventListener("click", async () => {
    const kind = button.dataset.key;
    button.disabled = true;
    const response = await fetch("/api/extension/key", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind }) });
    button.disabled = false;
    if (!response.ok) { alert("No pude crear la clave. Entrá de nuevo a JARVIS."); return; }
    const { token } = await response.json();
    text("value-" + kind).value = token;
    text("box-" + kind).hidden = false;
    text("value-" + kind).select();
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
