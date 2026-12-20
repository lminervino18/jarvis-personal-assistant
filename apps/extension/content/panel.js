(async () => {
  if (window.top !== window || window.__jarvisPanel) return;
  window.__jarvisPanel = true;
  const { pageText } = await import(chrome.runtime.getURL("lib/actions.js"));

  const INTERACTIVE =
    'a[href], button, input, textarea, select, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [contenteditable="true"], [contenteditable=""]';

  let host = null;
  let ui = null;
  let mode = "ask";
  let running = false;
  let pendingGoal = null;
  let history = [];

  const send = (message) => chrome.runtime.sendMessage(message).catch(() => ({ error: "La extensión se actualizó. Recargá la página." }));

  function remember(role, text) {
    history.push({ role, text: text.slice(0, 3000) });
    history = history.slice(-12);
  }

  function build() {
    host = document.createElement("div");
    host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;display:none";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `
<style>
*{box-sizing:border-box}
.box{width:min(400px,calc(100vw - 32px));max-height:70vh;display:flex;flex-direction:column;background:#070b12;color:#dbe7f5;border:1px solid #2b6a94;border-radius:16px;box-shadow:0 12px 50px #000a;font:14px/1.5 system-ui,sans-serif;overflow:hidden}
header{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid #1b2a3f}
header b{color:#7fd8ff;letter-spacing:.08em;flex:1}
.modes button{background:none;border:1px solid #1f3a52;color:#8aa0b8;padding:4px 10px;border-radius:999px;cursor:pointer;font:inherit;font-size:12px}
.modes button.on{background:#12324a;color:#dff4ff;border-color:#2b6a94}
.x{background:none;border:0;color:#8aa0b8;font-size:18px;cursor:pointer}
.log{flex:1;overflow:auto;padding:12px;min-height:80px;display:flex;flex-direction:column;gap:8px}
.m{padding:8px 11px;border-radius:12px;white-space:pre-wrap;word-break:break-word}
.me{background:#12324a;align-self:flex-end;max-width:90%}
.ai{background:#0e1622;border:1px solid #1b2a3f}
.step{color:#8aa0b8;font-size:13px}
.err{color:#ff9b9b}
footer{border-top:1px solid #1b2a3f;padding:10px 12px;display:flex;flex-direction:column;gap:8px}
textarea{width:100%;resize:none;background:#0e1622;color:#dbe7f5;border:1px solid #1f3a52;border-radius:10px;padding:8px 10px;font:inherit;height:56px}
.row{display:flex;align-items:center;gap:10px;font-size:12px;color:#8aa0b8}
.row label{flex:1;display:flex;gap:6px;align-items:center;cursor:pointer}
.go{background:#12324a;color:#dff4ff;border:1px solid #2b6a94;border-radius:10px;padding:7px 14px;cursor:pointer;font:inherit}
.go.stop{background:#3a1620;border-color:#7a2c3d}
.hint{font-size:12px;color:#8aa0b8;padding:0 12px 8px}
</style>
<div class="box">
  <header><b>JARVIS</b><span class="modes"><button data-mode="ask" class="on">Preguntar</button> <button data-mode="act">Hacer en la página</button></span><button class="x" title="Cerrar (Esc)">×</button></header>
  <div class="log"></div>
  <div class="hint"></div>
  <footer>
    <textarea placeholder="Preguntale algo a JARVIS sobre esta página…"></textarea>
    <div class="row"><label><input type="checkbox" class="screen" checked> Mirar la pantalla</label><button class="go">Enviar</button></div>
  </footer>
</div>`;
    document.documentElement.append(host);
    ui = {
      log: shadow.querySelector(".log"),
      hint: shadow.querySelector(".hint"),
      input: shadow.querySelector("textarea"),
      screen: shadow.querySelector(".screen"),
      go: shadow.querySelector(".go"),
      modes: [...shadow.querySelectorAll("[data-mode]")],
    };
    shadow.querySelector(".x").addEventListener("click", close);
    ui.go.addEventListener("click", (event) => event.isTrusted && submit());
    ui.input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (!event.isTrusted) return;
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        submit();
      }
      if (event.key === "Escape") close();
    });
    ui.input.addEventListener("keyup", (event) => event.stopPropagation());
    ui.input.addEventListener("keypress", (event) => event.stopPropagation());
    for (const button of ui.modes) button.addEventListener("click", (event) => event.isTrusted && setMode(button.dataset.mode));
    for (const turn of history) line(turn.role === "owner" ? "me" : "ai", turn.text, false);
  }

  function setMode(next) {
    mode = next;
    for (const button of ui.modes) button.classList.toggle("on", button.dataset.mode === mode);
    ui.input.placeholder = mode === "ask" ? "Preguntale algo a JARVIS sobre esta página…" : "Decile qué hacer en esta página…";
    ui.hint.textContent = mode === "act" ? "JARVIS va a hacer clics y escribir por vos, hasta 20 pasos. Podés frenarlo." : "";
  }

  function line(kind, text, save = true) {
    const node = document.createElement("div");
    node.className = `m ${kind}`;
    node.textContent = text;
    ui.log.append(node);
    ui.log.scrollTop = ui.log.scrollHeight;
    if (save && (kind === "me" || kind === "ai")) remember(kind === "me" ? "owner" : "jarvis", text);
    return node;
  }

  function busy(value) {
    running = value;
    ui.go.textContent = value ? (mode === "act" ? "Frenar" : "Pensando…") : "Enviar";
    ui.go.classList.toggle("stop", value && mode === "act");
    ui.go.disabled = value && mode !== "act";
  }

  async function ready() {
    const { ready: connected } = await send({ type: "jarvis-ready" });
    ui.hint.textContent = connected ? ui.hint.textContent : "Conectá JARVIS en las opciones de la extensión para usar el panel.";
    return connected;
  }

  async function submit() {
    if (running) {
      await send({ type: "agent-stop" });
      return;
    }
    const text = ui.input.value.trim();
    if (!text) return;
    ui.input.value = "";
    line("me", text);
    if (!(await ready())) return;
    if (mode === "ask") {
      busy(true);
      const thinking = line("step", "…", false);
      const reply = await send({ type: "ask", question: text, history: history.slice(0, -1).slice(-6), withScreen: ui.screen.checked });
      thinking.remove();
      busy(false);
      if (reply?.error) line("err", reply.error, false);
      else line("ai", reply.answer);
      return;
    }
    const goal = pendingGoal ? `${pendingGoal}\nRespuesta de Lorenzo: ${text}` : text;
    pendingGoal = null;
    busy(true);
    const started = await send({ type: "agent-start", goal });
    if (started?.error) {
      line("err", started.error, false);
      busy(false);
    }
  }

  function onAgentEvent(event) {
    if (!host) build();
    open();
    if (mode !== "act") setMode("act");
    if (event.kind === "step") {
      busy(true);
      line("step", `→ ${event.text}`, false);
      return;
    }
    if (event.kind === "ask") pendingGoal = event.goal;
    line(event.kind === "error" ? "err" : "ai", event.text);
    busy(false);
  }

  function open() {
    if (!host) build();
    host.style.display = "block";
    ui.input.focus();
  }

  function close() {
    if (host) host.style.display = "none";
  }

  function toggle() {
    if (host && host.style.display !== "none") close();
    else open();
  }

  function visible(element) {
    const box = element.getBoundingClientRect();
    if (box.width < 4 || box.height < 4) return false;
    const style = getComputedStyle(element);
    if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) return false;
    return box.bottom > 0 && box.right > 0 && box.top < innerHeight * 1.6 && box.left < innerWidth;
  }

  function labelOf(element) {
    const own = element.getAttribute("aria-label") || element.innerText || element.placeholder || element.title || element.alt || element.name || (element.type === "submit" ? element.value : "") || "";
    return own.replace(/\s+/g, " ").trim().slice(0, 100);
  }

  function snapshot() {
    for (const stamped of document.querySelectorAll("[data-jarvis-id]")) stamped.removeAttribute("data-jarvis-id");
    const elements = [];
    for (const element of document.querySelectorAll(INTERACTIVE)) {
      if (elements.length >= 90) break;
      if (!visible(element) || element.disabled) continue;
      const id = elements.length;
      element.setAttribute("data-jarvis-id", String(id));
      const type = element.tagName === "INPUT" ? element.type : "";
      const value = type === "password" ? "" : type === "checkbox" || type === "radio" ? (element.checked ? "marcado" : "sin marcar") : "value" in element ? String(element.value ?? "").slice(0, 100) : "";
      elements.push({
        id,
        tag: element.tagName.toLowerCase(),
        role: element.getAttribute("role") ?? "",
        label: labelOf(element),
        type,
        value,
        href: element.tagName === "A" ? (element.href ?? "").slice(0, 200) : "",
      });
    }
    return { url: location.href, title: document.title, elements };
  }

  function flash(element) {
    const before = element.style.outline;
    element.style.outline = "3px solid #7fd8ff";
    setTimeout(() => (element.style.outline = before), 900);
  }

  function writeValue(element, text) {
    if (element.isContentEditable) {
      element.focus();
      document.execCommand("selectAll");
      document.execCommand("insertText", false, text);
      return;
    }
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(element, text);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function perform(action) {
    if (action.type === "scroll") {
      window.scrollBy({ top: action.dy, behavior: "smooth" });
      return "hecho";
    }
    const element = document.querySelector(`[data-jarvis-id="${action.id}"]`);
    if (!element) return "ese elemento ya no está";
    element.scrollIntoView({ block: "center", inline: "center" });
    flash(element);
    if (action.type === "click") {
      element.click();
      return "hecho";
    }
    if (/password|cc-|one-time-code/i.test(`${element.type} ${element.autocomplete}`) || /cvv|cvc|card|tarjeta|otp/i.test(`${element.name} ${element.id}`)) return "no escribo contraseñas, tarjetas ni códigos";
    element.focus();
    writeValue(element, action.text);
    if (action.submit) {
      for (const name of ["keydown", "keypress", "keyup"]) element.dispatchEvent(new KeyboardEvent(name, { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      element.form?.requestSubmit?.();
    }
    return "hecho";
  }

  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    switch (message.type) {
      case "toggle-panel":
        toggle();
        break;
      case "hide-panel":
        if (host) host.style.visibility = "hidden";
        break;
      case "show-panel":
        if (host) host.style.visibility = "visible";
        break;
      case "page-info":
        respond({ url: location.href, title: document.title, text: pageText(document.body?.innerText ?? ""), selection: String(getSelection() ?? "").slice(0, 4000) });
        break;
      case "snapshot":
        respond(snapshot());
        break;
      case "perform":
        respond({ result: perform(message.action) });
        break;
      case "agent-event":
        onAgentEvent(message.event);
        break;
      default:
    }
  });

  addEventListener(
    "keydown",
    (event) => {
      if (!event.isTrusted || event.key.toLowerCase() !== "j" || event.shiftKey) return;
      const combo = ((event.ctrlKey || event.metaKey) && !event.altKey) || (event.altKey && !event.ctrlKey && !event.metaKey);
      if (!combo) return;
      event.preventDefault();
      event.stopPropagation();
      toggle();
    },
    true,
  );
})();
