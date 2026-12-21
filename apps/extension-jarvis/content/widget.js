(async () => {
  if (window.top !== window || window.__jarvisWidget) return;
  window.__jarvisWidget = true;
  const chat = await import(chrome.runtime.getURL("lib/chat.js"));
  const { startCore } = await import(chrome.runtime.getURL("lib/core.js"));

  const STATES = { idle: "idle", listening: "listening", transcribing: "transcribing", thinking: "thinking", speaking: "speaking", working: "using_tool", error: "error" };
  const LABELS = { idle: "JARVIS", listening: "Te escucho", transcribing: "Entendiendo…", thinking: "Pensando…", speaking: "Hablando", working: "Trabajando…", error: "Ups" };
  const DRAG_PX = 5;
  const MIN_SIZE = { width: 56, height: 56 };
  const ICONS = {
    eye: '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    voice: '<path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/>',
    talk: '<path d="M3 12h2M7 8v8M11 5v14M15 8v8M19 10v4M21 12h0"/>',
    fresh: '<path d="M4 4v6h6"/><path d="M5.5 15a8 8 0 1 0 1.6-8.3L4 10"/>',
    min: '<path d="M6 12h12"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    send: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="2"/>',
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;

  const CSS = `
*{box-sizing:border-box}
:host{all:initial}
.root{position:fixed;left:0;top:0;z-index:2147483647;display:none;font:13.5px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#dbe7f5;will-change:transform}
.root.on{display:block}
.root.settle{transition:transform .35s cubic-bezier(.16,1,.3,1)}
.card{width:360px;display:flex;flex-direction:column;background:linear-gradient(180deg,rgba(13,20,32,.97),rgba(8,12,20,.97));border:1px solid rgba(70,227,255,.22);border-radius:22px;box-shadow:0 18px 50px rgba(0,0,0,.5),0 0 0 1px rgba(255,255,255,.03) inset,0 0 40px rgba(43,140,255,.1);overflow:hidden;transform-origin:var(--ox,100%) var(--oy,100%);animation:enter .34s cubic-bezier(.16,1,.3,1) both;transition:width .3s cubic-bezier(.16,1,.3,1),border-radius .3s ease,box-shadow .3s ease}
@keyframes enter{from{opacity:0;transform:scale(.92) translateY(10px)}}
.head{display:flex;align-items:center;gap:8px;padding:10px 8px 8px 10px;cursor:grab;user-select:none;touch-action:none}
.dragging .head{cursor:grabbing}
.orb{width:38px;height:38px;flex:none;cursor:pointer}
.orb canvas{width:100%;height:100%;display:block}
.title{flex:1;min-width:0}
.state{font-size:14px;font-weight:600;color:#eaf6ff;line-height:1.2}
.sub{font-size:11.5px;color:#7f97b2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-height:1.3em}
.tools{display:flex;gap:2px}
.tool{width:28px;height:28px;border:0;border-radius:9px;background:none;color:#6f879f;display:grid;place-items:center;cursor:pointer;transition:background .2s,color .2s}
.tool svg{width:16px;height:16px}
.tool:hover{background:rgba(70,227,255,.1);color:#cdefff}
.tool.on{color:#46e3ff;background:rgba(70,227,255,.12)}
.update{margin:0 10px 6px;padding:6px 10px;border-radius:10px;background:rgba(70,227,255,.09);border:1px solid rgba(70,227,255,.25);color:#bfeeff;font-size:12px}
.update[hidden]{display:none}
.update a{color:#7fd8ff;margin-left:8px;font-weight:600}
.thread{max-height:290px;min-height:0;overflow:auto;padding:2px 12px 8px;display:flex;flex-direction:column;gap:6px;scrollbar-width:thin;scrollbar-color:rgba(70,227,255,.25) transparent}
.thread:empty{display:none}
.msg{max-width:88%;padding:8px 12px;border-radius:16px;animation:rise .35s cubic-bezier(.16,1,.3,1) both;word-wrap:break-word;overflow-wrap:anywhere}
.msg p{margin:0 0 5px}
.msg p:last-child{margin:0}
.msg p.li{padding-left:14px;position:relative}
.msg p.li::before{content:"";position:absolute;left:2px;top:.65em;width:5px;height:5px;border-radius:50%;background:#46e3ff;opacity:.8}
.user{align-self:flex-end;background:linear-gradient(180deg,rgba(43,140,255,.32),rgba(43,92,255,.24));border:1px solid rgba(70,160,255,.3);color:#f2f9ff;border-bottom-right-radius:6px}
.bot{align-self:flex-start;background:rgba(255,255,255,.055);border:1px solid rgba(255,255,255,.07);color:#e6f1fb;border-bottom-left-radius:6px}
.bot strong{color:#fff}
.err{border-color:rgba(245,184,65,.4);color:#ffd9a0}
.step{align-self:flex-start;color:#7f97b2;font-size:12px;padding:0 6px;animation:rise .3s ease both}
.live{align-self:flex-start;display:flex;align-items:center;gap:8px;color:#9fdcf0;font-size:12px;padding:2px 6px}
.live i{width:7px;height:7px;border-radius:50%;background:#46e3ff;box-shadow:0 0 10px #46e3ff;animation:pulse 1.1s ease-in-out infinite}
@keyframes rise{from{opacity:0;transform:translateY(8px)}}
@keyframes pulse{50%{transform:scale(.5);opacity:.5}}
.hint{padding:2px 18px 10px;color:#6c8399;font-size:12.5px}
.bar{display:flex;align-items:flex-end;gap:6px;margin:2px 10px 10px;padding:6px 6px 6px 12px;background:rgba(14,22,34,.9);border:1px solid rgba(70,227,255,.2);border-radius:18px;transition:border-color .2s,box-shadow .2s}
.bar:focus-within{border-color:rgba(70,227,255,.5);box-shadow:0 0 0 3px rgba(70,227,255,.08)}
textarea{flex:1;resize:none;background:none;border:0;outline:none;color:#eaf6ff;font:inherit;font-size:14px;line-height:1.45;max-height:90px;padding:5px 0;min-width:0}
textarea::placeholder{color:#5f7690}
.round{position:relative;flex:none;width:32px;height:32px;border-radius:50%;border:1px solid rgba(70,227,255,.28);background:rgba(18,50,74,.6);color:#bfeeff;display:grid;place-items:center;cursor:pointer;transition:background .2s,transform .2s}
.round svg{width:16px;height:16px}
.round:hover{background:rgba(24,70,104,.85);transform:scale(1.06)}
.mic.on{background:rgba(70,227,255,.92);color:#041018;border-color:transparent}
.mic.on::after{content:"";position:absolute;inset:-5px;border-radius:50%;border:2px solid rgba(70,227,255,.5);animation:ring 1.4s ease-out infinite}
@keyframes ring{from{transform:scale(.85);opacity:1}to{transform:scale(1.35);opacity:0}}
.send.stop{background:rgba(255,120,110,.2);border-color:rgba(255,120,110,.5);color:#ffb3ab}
.min .card{width:56px;border-radius:50%;box-shadow:0 10px 30px rgba(0,0,0,.5),0 0 26px rgba(70,227,255,.25)}
.min .head{padding:9px}
.min .title,.min .tools,.min .thread,.min .bar,.min .update,.min .hint{display:none}
@media(prefers-reduced-motion:reduce){.card,.msg,.step{animation:none}.root.settle{transition:none}.mic.on::after,.live i{animation:none}}
`;

  let host = null;
  let ui = null;
  let stopCore = null;
  let local = { open: false, min: false, pos: chat.DEFAULT_POSITION, prefs: { voice: false, screen: true, talk: false } };
  let thread = chat.emptyThread();
  let localPhase = null;
  let spokenLast = false;
  let rendered = { key: "", sigs: [] };
  let dragging = null;
  const levels = { input: 0, output: 0 };

  const send = (message) => chrome.runtime.sendMessage(message).catch(() => ({ error: "La extensión se actualizó. Recargá la página." }));
  const phase = () => localPhase ?? thread.status.phase;

  function build() {
    host = document.createElement("div");
    host.style.cssText = "all:initial";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>${CSS}</style>
<div class="root">
  <section class="card" role="dialog" aria-label="JARVIS">
    <header class="head">
      <div class="orb" title="Tocá para frenar o abrir"><canvas></canvas></div>
      <div class="title"><div class="state">JARVIS</div><div class="sub"></div></div>
      <div class="tools">
        <button class="tool" data-tool="screen" title="Ver la pantalla cuando pregunto" type="button">${icon("eye")}</button>
        <button class="tool" data-tool="voice" title="Responder con voz" type="button">${icon("voice")}</button>
        <button class="tool" data-tool="talk" title="Conversar: te vuelve a escuchar solo" type="button">${icon("talk")}</button>
        <button class="tool" data-tool="fresh" title="Nueva conversación" type="button">${icon("fresh")}</button>
        <button class="tool" data-tool="min" title="Achicar" type="button">${icon("min")}</button>
        <button class="tool" data-tool="close" title="Cerrar" type="button">${icon("close")}</button>
      </div>
    </header>
    <div class="update" hidden></div>
    <div class="thread" aria-live="polite"></div>
    <div class="hint">Preguntame algo o decime qué hacer. Yo me encargo.</div>
    <div class="bar">
      <textarea rows="1" maxlength="3000" placeholder="Escribile a JARVIS…"></textarea>
      <button class="round mic" title="Hablar" type="button">${icon("mic")}</button>
      <button class="round send" title="Enviar" type="button">${icon("send")}</button>
    </div>
  </section>
</div>`;
    document.documentElement.append(host);
    const q = (selector) => shadow.querySelector(selector);
    ui = {
      root: q(".root"),
      card: q(".card"),
      head: q(".head"),
      canvas: q("canvas"),
      orb: q(".orb"),
      state: q(".state"),
      sub: q(".sub"),
      update: q(".update"),
      thread: q(".thread"),
      hint: q(".hint"),
      input: q("textarea"),
      mic: q(".mic"),
      send: q(".send"),
      tools: [...shadow.querySelectorAll("[data-tool]")],
    };
    const trusted = (handler) => (event) => {
      if (event.isTrusted) handler(event);
    };
    for (const button of ui.tools) button.addEventListener("click", trusted(() => onTool(button.dataset.tool)));
    ui.send.addEventListener("click", trusted(onSend));
    ui.mic.addEventListener("click", trusted(toggleMic));
    ui.head.addEventListener("pointerdown", trusted(startDrag));
    ui.head.addEventListener("pointermove", onDrag);
    ui.head.addEventListener("pointerup", endDrag);
    ui.head.addEventListener("pointercancel", endDrag);
    ui.input.addEventListener("input", grow);
    ui.input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (!event.isTrusted) return;
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        onSend();
      }
      if (event.key === "Escape") ui.input.blur();
    });
    ui.input.addEventListener("keyup", (event) => event.stopPropagation());
    ui.input.addEventListener("keypress", (event) => event.stopPropagation());
    ui.thread.addEventListener("pointerdown", (event) => event.stopPropagation());
  }

  function grow() {
    ui.input.style.height = "auto";
    ui.input.style.height = `${Math.min(ui.input.scrollHeight, 90)}px`;
  }

  function size() {
    if (local.min) return MIN_SIZE;
    const box = ui?.card.getBoundingClientRect();
    return box && box.width > 0 ? { width: box.width, height: box.height } : chat.SIZE;
  }

  function place(animate) {
    if (!ui) return;
    const spot = chat.placeWidget(local.pos, { width: innerWidth, height: innerHeight }, size());
    ui.root.classList.toggle("settle", animate);
    ui.root.style.transform = `translate(${spot.x}px, ${spot.y}px)`;
    ui.card.style.setProperty("--ox", local.pos.fx > 0.5 ? "100%" : "0%");
    ui.card.style.setProperty("--oy", local.pos.fy > 0.5 ? "100%" : "0%");
  }

  function applyLocal() {
    if (!local.open) {
      if (ui) {
        ui.root.classList.remove("on");
        stopCore?.();
        stopCore = null;
      }
      return;
    }
    if (!ui) build();
    ui.root.classList.toggle("min", local.min);
    ui.root.classList.add("on");
    for (const button of ui.tools) {
      const name = button.dataset.tool;
      if (name === "screen" || name === "voice" || name === "talk") button.classList.toggle("on", Boolean(local.prefs[name]));
    }
    if (!stopCore) stopCore = startCore(ui.canvas, () => STATES[phase()] ?? "idle", () => levels);
    place(false);
    paint();
  }

  function paint() {
    if (!ui) return;
    const current = phase();
    ui.state.textContent = LABELS[current] ?? "JARVIS";
    const working = current === "working" || current === "thinking";
    ui.sub.textContent = current === "listening" ? "Hablá, te frena el silencio." : (thread.status.label ?? "");
    ui.send.classList.toggle("stop", working);
    ui.send.innerHTML = icon(working ? "stop" : "send");
    ui.send.title = working ? "Frenar" : "Enviar";
    ui.mic.classList.toggle("on", current === "listening");
    ui.input.placeholder = working ? "Podés seguir escribiendo…" : "Escribile a JARVIS…";
    ui.hint.hidden = thread.messages.length > 0;
    renderThread();
  }

  function markdown(text) {
    const box = document.createDocumentFragment();
    for (const raw of text.split("\n")) {
      if (!raw.trim()) continue;
      const bullet = /^\s*(?:[-*•]|\d+[.)])\s+/.exec(raw);
      const paragraph = document.createElement("p");
      if (bullet) paragraph.className = "li";
      for (const part of raw.replace(bullet?.[0] ?? "", "").trim().split(/(\*\*[^*]+\*\*)/)) {
        if (!part) continue;
        const strong = part.startsWith("**") && part.endsWith("**");
        const node = document.createElement(strong ? "strong" : "span");
        node.textContent = strong ? part.slice(2, -2) : part;
        paragraph.append(node);
      }
      box.append(paragraph);
    }
    return box;
  }

  function messageNode(message) {
    if (message.role === "step") {
      const node = document.createElement("div");
      node.className = "step";
      node.textContent = `→ ${message.text}`;
      return node;
    }
    const node = document.createElement("div");
    node.className = message.role === "user" ? "msg user" : message.role === "error" ? "msg bot err" : "msg bot";
    if (message.role === "user") node.textContent = message.text;
    else node.append(markdown(message.text));
    return node;
  }

  function renderThread() {
    const sigs = thread.messages.map((message) => `${message.at}${message.role}`);
    const key = String(thread.id);
    const stale = key !== rendered.key || sigs.length < rendered.sigs.length || rendered.sigs.some((sig, index) => sig !== sigs[index]);
    const nearEnd = ui.thread.scrollHeight - ui.thread.scrollTop - ui.thread.clientHeight < 60;
    ui.thread.querySelector(".live")?.remove();
    if (stale) {
      ui.thread.replaceChildren();
      rendered = { key, sigs: [] };
    }
    for (const message of thread.messages.slice(rendered.sigs.length)) ui.thread.append(messageNode(message));
    rendered.sigs = sigs;
    const current = phase();
    if (current === "working" || current === "thinking") {
      const live = document.createElement("div");
      live.className = "live";
      live.innerHTML = "<i></i><span></span>";
      live.lastChild.textContent = thread.status.label || LABELS[current];
      ui.thread.append(live);
    }
    if (stale || nearEnd) ui.thread.scrollTop = ui.thread.scrollHeight;
    if (local.open) place(false);
  }

  function onTool(name) {
    if (name === "close") return save({ open: false });
    if (name === "min") return save({ min: !local.min });
    if (name === "fresh") {
      void send({ type: "chat-new" });
      ui.input.focus();
      return undefined;
    }
    const prefs = { ...local.prefs, [name]: !local.prefs[name] };
    if (name === "talk" && prefs.talk) prefs.voice = true;
    if (name === "voice" && !prefs.voice) {
      prefs.talk = false;
      void send({ type: "play-stop" });
    }
    return save({ prefs });
  }

  function save(change) {
    local = { ...local, ...change };
    void chrome.storage.local.set({ widget: local }).catch(() => undefined);
    applyLocal();
  }

  function startDrag(event) {
    if (event.target instanceof Element && event.target.closest(".tool")) return;
    dragging = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: chat.placeWidget(local.pos, { width: innerWidth, height: innerHeight }, size()), moved: false };
    ui.head.setPointerCapture(event.pointerId);
  }

  function onDrag(event) {
    if (!dragging || event.pointerId !== dragging.id) return;
    const dx = event.clientX - dragging.x;
    const dy = event.clientY - dragging.y;
    if (!dragging.moved && Math.hypot(dx, dy) < DRAG_PX) return;
    dragging.moved = true;
    ui.root.classList.add("dragging");
    ui.root.classList.remove("settle");
    const point = { x: dragging.origin.x + dx, y: dragging.origin.y + dy };
    local = { ...local, pos: chat.positionFrom(point, { width: innerWidth, height: innerHeight }, size()) };
    place(false);
  }

  function endDrag(event) {
    if (!dragging || event.pointerId !== dragging.id) return;
    const { moved } = dragging;
    dragging = null;
    ui.root.classList.remove("dragging");
    if (moved) save({});
    else if (local.min) save({ min: false });
    else if (event.target instanceof Element && event.target.closest(".orb")) onOrb();
  }

  function onOrb() {
    const current = phase();
    if (current === "speaking") void send({ type: "play-stop" });
    else if (current === "listening") void finishListening();
    else if (current === "working" || current === "thinking") void send({ type: "chat-stop" });
  }

  async function onSend() {
    const current = phase();
    if (current === "listening") return finishListening();
    if (current === "working" || current === "thinking") {
      const text = ui.input.value.trim();
      if (!text) return send({ type: "chat-stop" });
    }
    const text = ui.input.value.trim();
    if (!text || current === "transcribing") return undefined;
    return submit(text, false);
  }

  async function submit(text, spoken) {
    ui.input.value = "";
    grow();
    spokenLast = spoken;
    await send({ type: "play-stop" });
    const reply = await send({ type: "chat-send", text, spoken, screen: local.prefs.screen });
    if (reply?.error) await send({ type: "chat-error", text: reply.error });
  }

  async function toggleMic() {
    const current = phase();
    if (current === "listening") return finishListening();
    if (current === "transcribing") return undefined;
    await send({ type: "play-stop" });
    const started = await send({ type: "voice-start" });
    if (!started?.ok) {
      localPhase = null;
      await send({ type: "chat-error", text: started?.error ?? "No pude usar el micrófono." });
      return undefined;
    }
    levels.input = 0;
    localPhase = "listening";
    paint();
    return undefined;
  }

  async function finishListening() {
    localPhase = "transcribing";
    paint();
    const reply = await send({ type: "voice-stop" });
    localPhase = null;
    if (!reply?.text) {
      paint();
      if (reply?.error) await send({ type: "chat-error", text: reply.error });
      spokenLast = false;
      return;
    }
    paint();
    await submit(reply.text, true);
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

  async function start() {
    const stored = await chrome.storage.local.get("widget").catch(() => ({}));
    local = { ...local, ...(stored.widget ?? {}), prefs: { ...local.prefs, ...(stored.widget?.prefs ?? {}) } };
    thread = (await chrome.storage.session.get("thread").catch(() => ({}))).thread ?? thread;
    applyLocal();
    if (local.open) void send({ type: "update" }).then((answer) => ui && answer?.update && paintUpdate(answer.update));
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes.thread) {
      thread = changes.thread.newValue ?? chat.emptyThread();
      if (local.open && ui) paint();
      return;
    }
    if (area !== "local") return;
    if (changes.widget && !dragging) {
      const next = changes.widget.newValue;
      local = { ...local, ...next, prefs: { ...local.prefs, ...(next?.prefs ?? {}) } };
      applyLocal();
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    switch (message.type) {
      case "widget-ping":
        respond({ ok: true });
        break;
      case "voice-level":
        levels[message.source] = message.value;
        break;
      case "voice-auto-stop":
        if (ui && phase() === "listening") void finishListening();
        break;
      case "play-ended":
        levels.output = 0;
        if (ui && local.open && local.prefs.talk && spokenLast && phase() === "idle") void toggleMic();
        break;
      default:
    }
    return false;
  });

  addEventListener("resize", () => place(true));
  void start();
})();
