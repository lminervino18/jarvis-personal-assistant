(async () => {
  if (window.top !== window || window.__jarvisPanel) return;
  window.__jarvisPanel = true;
  const { pageText } = await import(chrome.runtime.getURL("lib/actions.js"));
  const { startCore } = await import(chrome.runtime.getURL("lib/core.js"));

  const INTERACTIVE =
    'a[href], button, input, textarea, select, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [contenteditable="true"], [contenteditable=""]';
  const STATES = { idle: "idle", listening: "listening", transcribing: "transcribing", thinking: "thinking", speaking: "speaking", working: "using_tool", error: "error" };
  const LABELS = { idle: "Decime", listening: "Te escucho", transcribing: "Entendiendo", thinking: "Pensando", speaking: "Hablando", working: "En eso", error: "Ups" };
  const FRESH_MS = 5 * 60_000;
  const CLOSE_MS = 260;

  let host = null;
  let ui = null;
  let stopCore = null;
  let closeTimer = 0;
  let mode = "ask";
  let phase = "idle";
  let pendingGoal = null;
  let lastAnswerAt = 0;
  let prefs = { voice: false, screen: true };
  const levels = { input: 0, output: 0 };

  const send = (message) => chrome.runtime.sendMessage(message).catch(() => ({ error: "La extensión se actualizó. Recargá la página." }));

  const CSS = `
*{box-sizing:border-box}
:host{all:initial}
.layer{position:fixed;inset:0;z-index:2147483647;display:none;font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#dbe7f5}
.backdrop{position:absolute;inset:0;background:radial-gradient(ellipse at 50% 30%,rgba(10,30,52,.55),rgba(2,5,10,.62));backdrop-filter:blur(5px) saturate(1.1);opacity:0;transition:opacity .38s ease}
.card{position:absolute;left:50%;top:15vh;width:min(580px,calc(100vw - 28px));transform:translate(-50%,22px) scale(.955);opacity:0;filter:blur(10px);background:linear-gradient(180deg,rgba(11,18,30,.9),rgba(6,10,18,.92));border:1px solid rgba(70,227,255,.2);border-radius:26px;box-shadow:0 30px 90px rgba(0,0,0,.6),0 0 0 1px rgba(255,255,255,.03) inset,0 0 70px rgba(43,140,255,.12);backdrop-filter:blur(22px) saturate(1.3);overflow:hidden;transition:transform .55s cubic-bezier(.16,1,.3,1),opacity .34s ease,filter .5s ease}
.card::before{content:"";position:absolute;left:-30%;top:0;width:60%;height:1px;background:linear-gradient(90deg,transparent,rgba(143,239,255,.95),transparent);opacity:0}
.open .backdrop{opacity:1}
.open .card{transform:translate(-50%,0) scale(1);opacity:1;filter:blur(0)}
.open .card::before{animation:scan 1.1s .25s cubic-bezier(.4,0,.2,1) both}
.leaving .card{transition-duration:.24s;transition-timing-function:cubic-bezier(.4,0,1,1)}
.top{display:flex;align-items:center;gap:14px;padding:16px 16px 4px 18px}
.orb{width:88px;height:88px;flex:none;cursor:pointer;transform:scale(.55) rotate(-50deg);opacity:0;transition:transform .85s cubic-bezier(.16,1,.3,1) .08s,opacity .5s ease .08s}
.open .orb{transform:none;opacity:1}
.orb canvas{width:100%;height:100%;display:block}
.head{flex:1;min-width:0;opacity:0;transform:translateX(-8px);transition:opacity .5s ease .22s,transform .6s cubic-bezier(.16,1,.3,1) .22s}
.open .head{opacity:1;transform:none}
.state{font-size:19px;font-weight:600;letter-spacing:.01em;color:#eaf6ff}
.sub{font-size:12.5px;color:#7f97b2;min-height:1.4em}
.icon{background:none;border:0;color:#6f879f;width:34px;height:34px;border-radius:10px;font-size:18px;cursor:pointer;transition:background .2s,color .2s}
.icon:hover{background:rgba(70,227,255,.1);color:#cdefff}
.answer{padding:6px 22px 4px 22px;max-height:38vh;overflow:auto;font-size:15.5px;line-height:1.6;color:#e6f1fb;scrollbar-width:thin}
.answer:empty{display:none}
.answer p{margin:0 0 8px}
.answer p.li{padding-left:16px;position:relative}
.answer p.li::before{content:"";position:absolute;left:3px;top:.7em;width:5px;height:5px;border-radius:50%;background:#46e3ff;opacity:.8}
.w{display:inline-block;opacity:0;transform:translateY(5px);filter:blur(3px);animation:word .5s cubic-bezier(.2,.8,.2,1) forwards}
strong.w{color:#fff}
.steps{padding:0 22px;color:#7f97b2;font-size:12.5px}
.steps div{padding:2px 0;animation:fade .4s ease both}
.steps:empty{display:none}
.bar{display:flex;align-items:flex-end;gap:8px;margin:12px 14px 6px;padding:8px 8px 8px 16px;background:rgba(14,22,34,.85);border:1px solid rgba(70,227,255,.16);border-radius:18px;transition:border-color .25s,box-shadow .3s}
.bar:focus-within{border-color:rgba(70,227,255,.5);box-shadow:0 0 0 4px rgba(70,227,255,.08),0 0 30px rgba(70,227,255,.12)}
textarea{flex:1;resize:none;background:none;border:0;outline:none;color:#eaf6ff;font:inherit;font-size:15.5px;line-height:1.5;max-height:120px;padding:6px 0}
textarea::placeholder{color:#5f7690}
.round{flex:none;width:38px;height:38px;border-radius:50%;border:1px solid rgba(70,227,255,.28);background:rgba(18,50,74,.6);color:#bfeeff;display:grid;place-items:center;cursor:pointer;position:relative;transition:transform .2s,background .25s,border-color .25s}
.round:hover{background:rgba(24,70,104,.8);transform:scale(1.06)}
.round svg{width:18px;height:18px}
.mic.on{background:rgba(70,227,255,.9);color:#041018;border-color:transparent}
.mic.on::after{content:"";position:absolute;inset:-6px;border-radius:50%;border:2px solid rgba(70,227,255,.55);animation:ring 1.4s ease-out infinite}
.send.stop{background:rgba(90,26,26,.8);border-color:#c62828;color:#ffd6d6}
.update{margin:0 16px 8px;padding:8px 12px;border-radius:12px;background:rgba(70,227,255,.09);border:1px solid rgba(70,227,255,.25);color:#bfeeff;font-size:13px}
.update[hidden]{display:none}
.update a{color:#7fd8ff;margin-left:10px;font-weight:600}
.chips{display:flex;align-items:center;gap:8px;padding:6px 16px 16px;flex-wrap:wrap}
.seg{display:flex;background:rgba(14,22,34,.8);border:1px solid rgba(70,227,255,.14);border-radius:999px;padding:2px}
.seg button,.chip{background:none;border:0;color:#7f97b2;font:inherit;font-size:12.5px;padding:4px 12px;border-radius:999px;cursor:pointer;transition:background .25s,color .25s}
.seg button.on{background:rgba(70,227,255,.16);color:#d8f6ff}
.chip{border:1px solid rgba(70,227,255,.14)}
.chip.on{background:rgba(70,227,255,.16);color:#d8f6ff;border-color:rgba(70,227,255,.35)}
.keys{margin-left:auto;font-size:11.5px;color:#4f6580}
@keyframes scan{0%{left:-30%;opacity:0}20%{opacity:1}100%{left:100%;opacity:0}}
@keyframes word{to{opacity:1;transform:none;filter:none}}
@keyframes fade{from{opacity:0;transform:translateY(4px)}}
@keyframes ring{from{transform:scale(.85);opacity:1}to{transform:scale(1.5);opacity:0}}
@media (prefers-reduced-motion:reduce){.card,.orb,.head,.backdrop{transition-duration:.01s;transition-delay:0s}.w{animation-duration:.01s;animation-delay:0s!important}.open .card::before,.mic.on::after{animation:none}}
`;

  function build() {
    host = document.createElement("div");
    host.style.cssText = "all:initial";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>${CSS}</style>
<div class="layer">
  <div class="backdrop"></div>
  <section class="card" role="dialog" aria-label="JARVIS">
    <div class="top">
      <div class="orb" title="Tocá para frenar"><canvas></canvas></div>
      <div class="head"><div class="state"></div><div class="sub"></div></div>
      <button class="icon fresh" title="Nueva consulta" type="button">↺</button>
      <button class="icon close" title="Cerrar (Esc)" type="button">×</button>
    </div>
    <div class="answer"></div>
    <div class="steps"></div>
    <div class="bar">
      <textarea rows="1" maxlength="3000"></textarea>
      <button class="round mic" title="Hablar" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg></button>
      <button class="round send" title="Enviar" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button>
    </div>
    <div class="update" hidden></div>
    <div class="chips">
      <div class="seg"><button data-mode="ask" class="on" type="button">Preguntar</button><button data-mode="act" type="button">Hacer</button></div>
      <button class="chip screen" type="button">Ver pantalla</button>
      <button class="chip voice" type="button">Voz</button>
      <span class="keys">Esc cierra</span>
    </div>
  </section>
</div>`;
    document.documentElement.append(host);
    const q = (selector) => shadow.querySelector(selector);
    ui = {
      layer: q(".layer"),
      backdrop: q(".backdrop"),
      canvas: q("canvas"),
      orb: q(".orb"),
      state: q(".state"),
      sub: q(".sub"),
      answer: q(".answer"),
      steps: q(".steps"),
      input: q("textarea"),
      mic: q(".mic"),
      send: q(".send"),
      update: q(".update"),
      screen: q(".screen"),
      voice: q(".voice"),
      modes: [...shadow.querySelectorAll("[data-mode]")],
    };
    const trusted = (handler) => (event) => {
      if (event.isTrusted) handler(event);
    };
    q(".close").addEventListener("click", trusted(close));
    q(".fresh").addEventListener("click", trusted(freshQuery));
    ui.backdrop.addEventListener("click", trusted(close));
    ui.orb.addEventListener("click", trusted(onOrb));
    ui.send.addEventListener("click", trusted(onSend));
    ui.mic.addEventListener("click", trusted(toggleMic));
    ui.screen.addEventListener("click", trusted(() => setPref("screen", !prefs.screen)));
    ui.voice.addEventListener("click", trusted(() => setPref("voice", !prefs.voice)));
    for (const button of ui.modes) button.addEventListener("click", trusted(() => setMode(button.dataset.mode)));
    ui.input.addEventListener("input", grow);
    ui.input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (!event.isTrusted) return;
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        onSend();
      }
      if (event.key === "Escape") close();
    });
    ui.input.addEventListener("keyup", (event) => event.stopPropagation());
    ui.input.addEventListener("keypress", (event) => event.stopPropagation());
    paintPrefs();
    setMode("ask");
  }

  function grow() {
    ui.input.style.height = "auto";
    ui.input.style.height = `${Math.min(ui.input.scrollHeight, 120)}px`;
  }

  function setPhase(next, sub = "") {
    phase = next;
    ui.state.textContent = LABELS[next];
    ui.sub.textContent = sub;
    const running = next === "working" || next === "thinking";
    ui.send.classList.toggle("stop", next === "working");
    ui.send.title = next === "working" ? "Frenar" : "Enviar";
    ui.mic.classList.toggle("on", next === "listening");
    ui.input.disabled = next === "transcribing" || next === "thinking";
    if (!running && next !== "transcribing") ui.input.disabled = false;
  }

  function setMode(next) {
    mode = next;
    for (const button of ui.modes) button.classList.toggle("on", button.dataset.mode === mode);
    ui.input.placeholder = mode === "ask" ? "Preguntale algo a JARVIS…" : "Decile qué hacer en esta página…";
    ui.sub.textContent = mode === "act" ? "Hago clics y escribo por vos, hasta 20 pasos." : "";
  }

  function paintPrefs() {
    ui.screen.classList.toggle("on", prefs.screen);
    ui.voice.classList.toggle("on", prefs.voice);
  }

  function setPref(name, value) {
    prefs = { ...prefs, [name]: value };
    paintPrefs();
    chrome.storage.local.set({ panelPrefs: prefs }).catch(() => undefined);
    if (name === "voice" && !value) send({ type: "play-stop" });
  }

  function renderAnswer(text) {
    ui.answer.replaceChildren();
    let count = 0;
    for (const raw of text.split("\n")) {
      if (!raw.trim()) continue;
      const bullet = /^\s*[-*•]\s+/.exec(raw);
      const paragraph = document.createElement("p");
      if (bullet) paragraph.className = "li";
      for (const part of raw.replace(bullet?.[0] ?? "", "").trim().split(/(\*\*[^*]+\*\*)/)) {
        if (!part) continue;
        const strong = part.startsWith("**") && part.endsWith("**");
        for (const word of (strong ? part.slice(2, -2) : part).split(/(\s+)/)) {
          if (!word) continue;
          if (/^\s+$/.test(word)) {
            paragraph.append(" ");
            continue;
          }
          const span = document.createElement(strong ? "strong" : "span");
          span.className = "w";
          span.style.animationDelay = `${Math.min(count++, 70) * 22}ms`;
          span.textContent = word;
          paragraph.append(span);
        }
      }
      ui.answer.append(paragraph);
    }
    ui.answer.scrollTop = 0;
    lastAnswerAt = Date.now();
  }

  function greeting(name) {
    const hour = new Date().getHours();
    const moment = hour < 6 ? "Buenas noches" : hour < 13 ? "Buen día" : hour < 20 ? "Buenas tardes" : "Buenas noches";
    return name ? `${moment}, ${name}. ¿Qué necesitás?` : `${moment}. ¿Qué necesitás?`;
  }

  async function speak(text) {
    const reply = await send({ type: "speak", text });
    if (reply?.error) {
      ui.sub.textContent = reply.error;
      return;
    }
    setPhase("speaking");
  }

  async function ask(question, spoken) {
    ui.steps.replaceChildren();
    setPhase("thinking");
    const reply = await send({ type: "ask", question, withScreen: prefs.screen });
    if (reply?.error) {
      renderAnswer(reply.error);
      setPhase("error");
      return;
    }
    renderAnswer(reply.answer);
    setPhase("idle");
    if (spoken || prefs.voice) await speak(reply.answer);
  }

  async function onSend() {
    if (phase === "working") {
      await send({ type: "agent-stop" });
      return;
    }
    if (phase === "listening") {
      await finishListening();
      return;
    }
    const text = ui.input.value.trim();
    if (!text || phase === "thinking" || phase === "transcribing") return;
    await submit(text, false);
  }

  async function submit(text, spoken) {
    ui.input.value = "";
    grow();
    await send({ type: "play-stop" });
    const connected = await send({ type: "jarvis-ready" });
    if (!connected?.ready) {
      renderAnswer("Conectá JARVIS en las opciones de la extensión para usar el panel.");
      setPhase("error");
      return;
    }
    if (mode === "ask") {
      await ask(text, spoken);
      return;
    }
    const goal = pendingGoal ? `${pendingGoal}\nRespuesta de Lorenzo: ${text}` : text;
    pendingGoal = null;
    ui.answer.replaceChildren();
    ui.steps.replaceChildren();
    setPhase("working", "Trabajando en la página…");
    const started = await send({ type: "agent-start", goal });
    if (started?.error) {
      renderAnswer(started.error);
      setPhase("error");
    }
  }

  async function toggleMic() {
    if (phase === "listening") {
      await finishListening();
      return;
    }
    if (phase === "thinking" || phase === "transcribing" || phase === "working") return;
    await send({ type: "play-stop" });
    const started = await send({ type: "voice-start" });
    if (!started?.ok) {
      renderAnswer(started?.error ?? "No pude usar el micrófono.");
      setPhase("error");
      return;
    }
    levels.input = 0;
    setPhase("listening", "Hablá, te frena el silencio.");
  }

  async function finishListening() {
    setPhase("transcribing");
    const reply = await send({ type: "voice-stop" });
    if (!reply?.text) {
      ui.input.value = "";
      setPhase("idle", reply?.error ?? "No te escuché. Probá de nuevo.");
      return;
    }
    ui.input.value = reply.text;
    grow();
    await submit(reply.text, true);
  }

  function onOrb() {
    if (phase === "speaking") send({ type: "play-stop" }).then(() => setPhase("idle"));
    else if (phase === "listening") finishListening();
  }

  function freshQuery() {
    send({ type: "new-session" });
    ui.answer.replaceChildren();
    ui.steps.replaceChildren();
    ui.input.value = "";
    grow();
    pendingGoal = null;
    lastAnswerAt = 0;
    setPhase("idle", "Memoria limpia.");
    ui.input.focus();
  }

  function onAgentEvent(event) {
    if (!host) build();
    if (!ui.layer.classList.contains("open")) open();
    if (mode !== "act") setMode("act");
    if (event.kind === "step") {
      setPhase("working", "Trabajando en la página…");
      const line = document.createElement("div");
      line.textContent = `→ ${event.text}`;
      ui.steps.append(line);
      while (ui.steps.childElementCount > 3) ui.steps.firstElementChild.remove();
      return;
    }
    if (event.kind === "ask") pendingGoal = event.goal;
    ui.steps.replaceChildren();
    renderAnswer(event.text);
    setPhase(event.kind === "error" ? "error" : "idle");
    if (event.kind === "done" && prefs.voice) speak(event.text);
  }

  function paintUpdate(info) {
    ui.update.replaceChildren();
    ui.update.hidden = !info;
    if (!info) return;
    ui.update.append(`Hay una versión nueva de JARVIS (${info.version}).`);
    for (const [label, href] of [["Descargar", info.zip], ["Guía", info.guide]]) {
      if (!href) continue;
      const link = document.createElement("a");
      link.textContent = label;
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      ui.update.append(link);
    }
  }

  async function open() {
    if (!host) build();
    clearTimeout(closeTimer);
    ui.layer.classList.remove("leaving");
    ui.layer.style.display = "block";
    const { panelPrefs } = await chrome.storage.local.get("panelPrefs").catch(() => ({}));
    prefs = { voice: false, screen: true, ...(panelPrefs ?? {}) };
    paintPrefs();
    void ui.layer.offsetWidth;
    ui.layer.classList.add("open");
    stopCore?.();
    stopCore = startCore(ui.canvas, () => STATES[phase], () => levels);
    const opened = await send({ type: "panel-opened" });
    void send({ type: "update" }).then((answer) => paintUpdate(answer?.update));
    if (Date.now() - lastAnswerAt > FRESH_MS || opened?.fresh) {
      ui.answer.replaceChildren();
      const hello = greeting(opened?.name ?? "");
      renderAnswer(hello);
      lastAnswerAt = Date.now();
      if (prefs.voice && opened?.ready) speak(hello);
    }
    setPhase(phase === "listening" || phase === "working" ? phase : "idle");
    ui.input.focus({ preventScroll: true });
  }

  function close() {
    if (!host || !ui.layer.classList.contains("open")) return;
    ui.layer.classList.remove("open");
    ui.layer.classList.add("leaving");
    send({ type: "voice-cancel" });
    closeTimer = setTimeout(() => {
      ui.layer.style.display = "none";
      stopCore?.();
      stopCore = null;
      if (phase === "listening" || phase === "speaking" || phase === "transcribing") setPhase("idle");
    }, CLOSE_MS);
  }

  function toggle() {
    if (host && ui.layer.classList.contains("open")) close();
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
        respond({ url: location.href, title: document.title, text: pageText(document.body?.innerText ?? "", 9000), selection: String(getSelection() ?? "").slice(0, 4000) });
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
      case "voice-level":
        levels[message.source] = message.value;
        break;
      case "voice-auto-stop":
        if (ui && phase === "listening") finishListening();
        break;
      case "play-ended":
        levels.output = 0;
        if (ui && phase === "speaking") setPhase("idle");
        break;
      default:
    }
  });

  addEventListener(
    "keydown",
    (event) => {
      if (!event.isTrusted) return;
      if (event.key === "Escape" && host && ui.layer.classList.contains("open")) {
        close();
        return;
      }
      if (event.key.toLowerCase() !== "j" || event.shiftKey) return;
      const combo = ((event.ctrlKey || event.metaKey) && !event.altKey) || (event.altKey && !event.ctrlKey && !event.metaKey);
      if (!combo) return;
      event.preventDefault();
      event.stopPropagation();
      toggle();
    },
    true,
  );
})();
