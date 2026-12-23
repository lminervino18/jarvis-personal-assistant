import type { Meeting, Segment } from "./meeting-store.js";

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);

const STYLE = `
:root{color-scheme:dark;--bg:#04060b;--label:#f5f5f7;--secondary:rgba(235,235,245,.62);--jarvis:#46e3ff;--accent:#0a84ff;--edge:rgba(255,255,255,.09)}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:radial-gradient(ellipse 80% 50% at 50% -10%,rgba(70,227,255,.16),transparent),radial-gradient(ellipse 60% 40% at 90% 30%,rgba(10,132,255,.1),transparent),var(--bg);color:var(--label);font:16px/1.6 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:720px;margin:0 auto;padding:44px 20px 96px}
h1{font-size:32px;line-height:1.15;letter-spacing:-.02em;margin:0 0 8px;background:linear-gradient(120deg,#fff,var(--jarvis));-webkit-background-clip:text;background-clip:text;color:transparent}
h1::before{content:"";display:block;width:46px;height:46px;margin-bottom:18px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#d7faff,var(--jarvis) 38%,#0a6bd6 72%,transparent 74%);box-shadow:0 0 44px rgba(70,227,255,.55),0 0 90px rgba(10,132,255,.3);animation:glow 4s ease-in-out infinite}
@keyframes glow{50%{box-shadow:0 0 60px rgba(70,227,255,.8),0 0 120px rgba(10,132,255,.4)}}
@media(prefers-reduced-motion:reduce){h1::before{animation:none}}
h2{font-size:20px;letter-spacing:-.01em;margin:38px 0 6px}
a{color:var(--jarvis)}
.muted{color:var(--secondary);font-size:15px}
button,.button{display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:0 20px;border-radius:999px;border:1px solid rgba(70,227,255,.35);background:linear-gradient(180deg,rgba(70,227,255,.22),rgba(10,132,255,.16));color:#eafcff;font:inherit;font-weight:600;cursor:pointer;text-decoration:none;transition:transform .15s ease,box-shadow .2s ease}
button:hover,.button:hover{box-shadow:0 0 24px rgba(70,227,255,.3);transform:translateY(-1px)}
button.danger{background:rgba(255,69,58,.16);border-color:rgba(255,69,58,.4)}
code,textarea{background:rgba(255,255,255,.06);border:1px solid var(--edge);border-radius:8px;padding:2px 7px;font:.9em ui-monospace,SFMono-Regular,Menlo,monospace}
textarea{width:100%;padding:12px;color:var(--label)}
.card{background:linear-gradient(180deg,rgba(255,255,255,.07),rgba(255,255,255,.035));border:1px solid var(--edge);border-radius:18px;padding:14px 18px;margin:10px 0;display:block;color:inherit;text-decoration:none;box-shadow:inset 0 1px 0 rgba(255,255,255,.05)}
a.card:hover{border-color:rgba(70,227,255,.35)}
.line{margin:10px 0}
.who{font-weight:600}
.tag{font-size:12px;margin-left:6px;opacity:.7}
video{width:100%;border-radius:16px;background:#000}
ol li{margin:8px 0}
.steps{counter-reset:step;list-style:none;padding:0;margin:14px 0}
.steps>li{counter-increment:step;position:relative;background:linear-gradient(180deg,rgba(255,255,255,.07),rgba(255,255,255,.035));border:1px solid var(--edge);border-radius:18px;padding:16px 18px 16px 64px;margin:12px 0;box-shadow:inset 0 1px 0 rgba(255,255,255,.05)}
.steps>li::before{content:counter(step);position:absolute;left:16px;top:14px;width:34px;height:34px;border-radius:50%;background:linear-gradient(135deg,var(--jarvis),var(--accent));color:#04121a;font-weight:800;display:flex;align-items:center;justify-content:center;box-shadow:0 0 18px rgba(70,227,255,.35)}
.steps b{color:#fff}
.tab{display:inline-flex;align-items:center;min-height:40px;padding:0 16px;border-radius:999px;border:1px solid var(--edge);background:rgba(255,255,255,.05);color:var(--label);text-decoration:none;font-weight:600}
.tab[aria-current]{background:linear-gradient(180deg,rgba(70,227,255,.24),rgba(10,132,255,.18));border-color:rgba(70,227,255,.4);color:#eafcff}
.tab-quiet{color:var(--secondary)}
.hero{background:linear-gradient(135deg,rgba(70,227,255,.12),rgba(10,132,255,.06));border:1px solid rgba(70,227,255,.22);border-radius:22px;padding:20px 22px;margin:16px 0}
.tabs{display:flex;gap:8px;flex-wrap:wrap;margin:18px 0 22px}
.warn{border-left:3px solid #ff9f0a;padding:2px 0 2px 14px;color:#ffd08a}
`;

function shell(title: string, body: string): string {
  const script = '<script src="/extension/page.js"></script>';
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

const NO_FILES = '<span class="muted">La descarga no está disponible en este servidor.</span>';

function zipButton(hasFiles: boolean, kind: string, label: string): string {
  return hasFiles ? `<a class="button" href="/extension/zip/${kind}" download>${label}</a>` : NO_FILES;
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

const RECORDER_USE = `<h2>Cómo se usa</h2>
<ol class="steps">
<li><b>Entrá a la reunión en Meet.</b> La extensión detecta la llamada y te avisa; si no empieza sola, tocá el ícono o usá <code>Alt+Shift+R</code>.</li>
<li><b>Chrome te pide compartir la pestaña</b> la primera vez en cada reunión: aceptá. Así se graba el video con las caras y las pantallas compartidas, y se transcribe quién habla.</li>
<li><b>Al terminar</b> se abre una pantalla: poné el título y elegí adónde va la reunión. Tocá <b>Guardar</b> y listo; el video queda una semana y la transcripción queda siempre.</li>
</ol>
<p class="warn">Avisá a quienes participan que la reunión se graba, sobre todo si es un cliente.</p>`;

const TROUBLESHOOTING = `<h2>Cómo se actualiza</h2>
<p>Cuando la extensión avise «Hay una versión nueva», descargá el zip y descomprimilo <b>encima de la misma carpeta</b>, reemplazando los archivos. En <code>chrome://extensions</code> tocá el botón de recargar de la extensión. La clave y las opciones se quedan: no hay que volver a pegarlas.</p>
<h2>Si algo no anda</h2>
<ul><li>«No se puede cargar»: elegiste la carpeta equivocada; tiene que ser la que contiene <code>manifest.json</code>.</li><li><li>Si el micrófono no graba: Opciones, «Permitir micrófono» otra vez.</li></ul>`;

export const INSTALL_TABS = [
  { id: "jarvis", label: "Guía de JARVIS" },
  { id: "grabador", label: "Guía del Grabador" },
  { id: "claves", label: "Claves" },
] as const;

export type InstallTab = (typeof INSTALL_TABS)[number]["id"];

function jarvisTab(hasFiles: boolean): string {
  return `<p class="muted">Un chat flotante de JARVIS que te acompaña en cualquier pestaña. Es solo para vos.</p>
<div class="hero"><p style="margin:0 0 10px">Descargá el zip. Después creá su clave en la pestaña <a href="?tab=claves">Claves</a>.</p>${zipButton(hasFiles, "jarvis", "Descargar JARVIS")}</div>
${guideSteps(
  "JARVIS",
  "JARVIS",
  "tu <b>nombre</b>, la <b>Dirección</b> de JARVIS y la <b>Clave</b> de JARVIS (la creás en la pestaña Claves). Tocá «Probar».",
  "<b>Usalo:</b> <code>Alt+J</code> abre o cierra el chat flotante (Ctrl+J no se puede: Chrome lo usa para las descargas; cambialo cuando quieras en <code>chrome://extensions/shortcuts</code> o en las Opciones de JARVIS). En páginas internas de Chrome, como la de extensiones, Chrome no deja que se abra. Escribile o hablale en el mismo lugar: te contesta ahí, y si hay que hacer algo lo hace solo (busca, abre links y pestañas, toca botones, completa formularios) y lo ves: un cursor se mueve por la página, la pestaña brilla y queda en un grupo «JARVIS». Podés mover el chat (se acuerda dónde lo dejaste), achicarlo o seguir en otra pestaña mientras trabaja. Frena con el botón de enviar, que se vuelve «Frenar».",
)}
${TROUBLESHOOTING}`;
}

function recorderTab(hasFiles: boolean): string {
  return `<p class="muted">Graba y transcribe tus reuniones de Meet y, al terminar, te pregunta adónde guardarlas. Para pasársela a otra persona, usá el link para externos de más abajo.</p>
<div class="hero"><p style="margin:0 0 10px">Descargá el zip. Para guardar en JARVIS necesitás la clave de reuniones (pestaña <a href="?tab=claves">Claves</a>).</p>${zipButton(hasFiles, "reuniones", "Descargar el Grabador")}</div>
${guideSteps(
  "el Grabador",
  "Grabador",
  "tu <b>nombre</b>; en «JARVIS» la <b>Dirección</b> y la <b>Clave</b>, que es la de reuniones (otra distinta de la de JARVIS); y, si querés mandarlas al workspace, en «Lorenzo + Juan» la dirección del workspace, <code>https://workspace.ovante.com.ar</code>, y su clave. Tocá «Probar» en cada una.",
  "<b>Listo.</b> Para grabar, mirá más abajo.",
)}
${RECORDER_USE}
${TROUBLESHOOTING}`;
}

function keysTab(origin: string): string {
  return `<p class="muted">Cada extensión tiene su propia clave. Se muestra una sola vez: copiala y pegala en las Opciones de la extensión. Si creás otra, la anterior deja de servir.</p>
<h2>Clave de JARVIS</h2>
<p class="muted">Para la extensión JARVIS (el chat Alt+J).</p>
${keyBlock("jarvis", origin)}
<h2>Clave del Grabador de reuniones</h2>
<p class="muted">Para que el Grabador guarde las reuniones en JARVIS. No sirve para hablar con JARVIS.</p>
${keyBlock("reuniones", origin)}
<h2>Clave del workspace</h2>
<p class="muted">Para mandar reuniones al workspace se crea allá: en el workspace, sección «Reuniones», «Conectar el Grabador de reuniones de Chrome».</p>
<p><a class="button" href="https://workspace.ovante.com.ar/reuniones" target="_blank" rel="noreferrer">Abrir el workspace</a></p>`;
}

/** The owner's page for both extensions: the two guides and the keys, as tabs. */
export function installPage(origin: string, hasFiles: boolean, tab: InstallTab): string {
  const nav = INSTALL_TABS.map((item) => `<a class="tab" href="?tab=${item.id}"${item.id === tab ? ' aria-current="page"' : ""}>${item.label}</a>`).join("");
  const body = tab === "jarvis" ? jarvisTab(hasFiles) : tab === "grabador" ? recorderTab(hasFiles) : keysTab(origin);
  return shell(
    "Extensiones de Chrome",
    `<h1>Extensiones de Chrome</h1>
<nav class="tabs" aria-label="Secciones">${nav}<a class="tab tab-quiet" href="/extension/reuniones">Reuniones guardadas</a></nav>
${body}
<p class="muted" style="margin-top:34px">Link para otras personas: <code>${escapeHtml(origin)}/extension/guia/grabador</code> <button type="button" data-copy="${escapeHtml(origin)}/extension/guia/grabador">Copiar</button></p>`,
  );
}

/** The guide of the recorder for anyone Lorenzo gives it to: no JARVIS, no keys of his, only how to install it and connect it. */
export function externalGuidePage(hasFiles: boolean): string {
  return shell(
    "Instalar el Grabador de reuniones",
    `<h1>Grabador de reuniones</h1>
<p class="muted">Una extensión de Chrome que graba y transcribe tus reuniones de Google Meet, con quién habló cada uno, y las guarda donde te indiquen.</p>
<div class="hero"><p style="margin:0 0 10px">Descargá la extensión y seguí los pasos:</p>${zipButton(hasFiles, "reuniones", "Descargar el zip")}</div>
<h2>Instalación (5 minutos)</h2>
${guideSteps(
  "el Grabador",
  "Grabador",
  "<b>Tu nombre</b> (cómo salís en las transcripciones) y, en el destino que te pasaron, la <b>Dirección</b> y la <b>Clave</b>. Tocá «Probar» para confirmar que conecta.",
  "<b>Listo.</b> Para grabar, mirá más abajo.",
)}
<h2>La clave</h2>
<p>La dirección y la clave te las da quien te pasó este link. Si son de un workspace de equipo, la clave se crea ahí mismo, en la sección «Reuniones», con el botón «Conectar el Grabador de reuniones de Chrome». Es personal: no la compartas.</p>
${RECORDER_USE}
${TROUBLESHOOTING}`,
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
for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    const done = await navigator.clipboard.writeText(button.dataset.copy).then(() => true, () => false);
    button.textContent = done ? "Copiado" : "No pude copiar";
    setTimeout(() => { button.textContent = "Copiar"; }, 2500);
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
