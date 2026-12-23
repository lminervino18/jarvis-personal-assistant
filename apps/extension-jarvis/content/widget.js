(async () => {
  if (window.top !== window || window.__jarvisWidget) return;
  window.__jarvisWidget = true;
  const chat = await import(chrome.runtime.getURL("lib/chat.js"));
  const { startCore } = await import(chrome.runtime.getURL("lib/core.js"));

  const STATES = { idle: "idle", listening: "listening", transcribing: "transcribing", thinking: "thinking", speaking: "speaking", working: "using_tool", error: "error" };
  const DRAG_PX = 5;
  const ICONS = {
    phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
    hang: '<path d="M3 15c4-4 14-4 18 0l-2.5 2.5-3-1.5v-2a11 11 0 0 0-7 0v2l-3 1.5z"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    send: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="2"/>',
    close: '<path d="M7 7l10 10M17 7L7 17"/>',
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;

  const CSS = `
*{box-sizing:border-box}
:host{all:initial}
.root{position:fixed;left:0;top:0;z-index:2147483647;display:none;font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#dbe7f5;will-change:transform}
.root.on{display:block}
.root.settle{transition:transform .35s cubic-bezier(.16,1,.3,1)}
.card{width:340px;display:flex;flex-direction:column;background:linear-gradient(180deg,rgba(13,20,32,.97),rgba(8,12,20,.97));border:1px solid rgba(70,227,255,.2);border-radius:26px;box-shadow:0 18px 50px rgba(0,0,0,.5),0 0 40px rgba(43,140,255,.1);overflow:hidden;cursor:grab;transform-origin:var(--ox,100%) var(--oy,100%);animation:enter .34s cubic-bezier(.16,1,.3,1) both}
.dragging .card{cursor:grabbing}
@keyframes enter{from{opacity:0;transform:scale(.92) translateY(10px)}}
.say{max-height:230px;overflow:auto;padding:16px 18px 4px;color:#e6f1fb;overflow-wrap:anywhere;scrollbar-width:thin;scrollbar-color:rgba(70,227,255,.25) transparent;cursor:auto;user-select:text}
.say[hidden]{display:none}
.say p{margin:0 0 6px}
.say p:last-child{margin:0}
.say p.li{padding-left:14px;position:relative}
.say p.li::before{content:"";position:absolute;left:2px;top:.65em;width:5px;height:5px;border-radius:50%;background:#46e3ff;opacity:.8}
.say strong{color:#fff}
.say.err{color:#ffd9a0}
.say.soft{color:#8fb0c9}
.say .live{display:flex;align-items:center;gap:9px;color:#9fdcf0}
.say .live i{flex:none;width:7px;height:7px;border-radius:50%;background:#46e3ff;box-shadow:0 0 10px #46e3ff;animation:pulse 1.1s ease-in-out infinite}
@keyframes pulse{50%{transform:scale(.5);opacity:.5}}
.update{margin:12px 14px 0;padding:6px 10px;border-radius:12px;background:rgba(70,227,255,.09);border:1px solid rgba(70,227,255,.25);color:#bfeeff;font-size:12px}
.update[hidden]{display:none}
.update a{color:#7fd8ff;margin-left:8px;font-weight:600}
.bar{display:flex;align-items:center;gap:8px;margin:10px 12px 12px;padding:6px 6px 6px 8px;background:rgba(14,22,34,.9);border:1px solid rgba(70,227,255,.18);border-radius:22px;cursor:auto;transition:border-color .2s,box-shadow .2s}
.bar:focus-within{border-color:rgba(70,227,255,.5);box-shadow:0 0 0 3px rgba(70,227,255,.08)}
.orb{width:38px;height:38px;flex:none;cursor:pointer}
.orb canvas{width:100%;height:100%;display:block}
textarea{flex:1;resize:none;background:none;border:0;outline:none;color:#eaf6ff;font:inherit;font-size:14px;line-height:1.45;max-height:90px;padding:6px 0;min-width:0}
textarea::placeholder{color:#5f7690}
.round{position:relative;flex:none;width:34px;height:34px;border-radius:50%;border:1px solid rgba(70,227,255,.28);background:rgba(18,50,74,.6);color:#bfeeff;display:grid;place-items:center;cursor:pointer;transition:background .2s,transform .2s}
.round svg{width:17px;height:17px}
.round:hover{background:rgba(24,70,104,.85);transform:scale(1.06)}
.round[hidden]{display:none}
.mic.on{background:rgba(70,227,255,.92);color:#041018;border-color:transparent}
.mic.on::after{content:"";position:absolute;inset:-5px;border-radius:50%;border:2px solid rgba(70,227,255,.5);animation:ring 1.4s ease-out infinite}
@keyframes ring{from{transform:scale(.85);opacity:1}to{transform:scale(1.35);opacity:0}}
.send.stop{background:rgba(255,120,110,.2);border-color:rgba(255,120,110,.5);color:#ffb3ab}
.hang{display:none;width:46px;height:46px;margin:0 auto 18px;border-radius:50%;border:0;background:rgba(255,100,90,.9);color:#fff;place-items:center;cursor:pointer;transition:transform .2s}
.hang svg{width:22px;height:22px}
.hang:hover{transform:scale(1.08)}
.close{position:absolute;top:-8px;right:-8px;width:24px;height:24px;border-radius:50%;border:1px solid rgba(70,227,255,.3);background:rgba(10,16,26,.96);color:#9fdcf0;display:grid;place-items:center;cursor:pointer;padding:0;opacity:.75;transition:opacity .2s,transform .2s}
.close svg{width:12px;height:12px}
.close:hover{opacity:1;transform:scale(1.1)}
.call .card{width:190px;border-radius:40px}
.call .say,.call textarea,.call .mic,.call .callbtn,.call .send,.call .update{display:none}
.call .bar{justify-content:center;margin:18px 12px 12px;padding:0;background:none;border:0;box-shadow:none}
.call .orb{width:130px;height:130px}
.call .hang{display:grid}
@media(prefers-reduced-motion:reduce){.card{animation:none}.root.settle{transition:none}.mic.on::after,.say .live i{animation:none}}
`;

  let host = null;
  let ui = null;
  let stopCore = null;
  let local = { open: false, pos: chat.DEFAULT_POSITION, prefs: { call: false } };
  let thread = chat.emptyThread();
  let localPhase = null;
  let dragging = null;
  let emptyTurns = 0;
  let wantListen = false;
  let listenBusy = false;
  let lastPhase = "idle";
  const levels = { input: 0, output: 0 };

  const send = (message) => chrome.runtime.sendMessage(message).catch(() => ({ error: "La extensión se actualizó. Recargá la página." }));
  const phase = () => localPhase ?? thread.status.phase;
  const inCall = () => Boolean(local.prefs.call);

  function build() {
    host = document.createElement("div");
    host.style.cssText = "all:initial";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>${CSS}</style>
<div class="root">
  <section class="card" role="dialog" aria-label="JARVIS">
    <div class="update" hidden></div>
    <div class="say" aria-live="polite" hidden></div>
    <div class="bar">
      <div class="orb" title="JARVIS"><canvas></canvas></div>
      <textarea rows="1" maxlength="3000" placeholder="Escribile a JARVIS…"></textarea>
      <button class="round mic" title="Hablar" type="button">${icon("mic")}</button>
      <button class="round callbtn" title="Llamar a JARVIS" type="button">${icon("phone")}</button>
      <button class="round send" title="Enviar" type="button" hidden>${icon("send")}</button>
    </div>
    <button class="hang" title="Colgar" type="button">${icon("hang")}</button>
  </section>
  <button class="close" title="Cerrar (Esc)" type="button">${icon("close")}</button>
</div>`;
    document.documentElement.append(host);
    const q = (selector) => shadow.querySelector(selector);
    const trusted = (handler) => (event) => {
      if (event.isTrusted) handler(event);
    };
    ui = {
      root: q(".root"),
      card: q(".card"),
      canvas: q("canvas"),
      orb: q(".orb"),
      update: q(".update"),
      say: q(".say"),
      input: q("textarea"),
      mic: q(".mic"),
      call: q(".callbtn"),
      send: q(".send"),
      hang: q(".hang"),
      close: q(".close"),
    };
    ui.close.addEventListener("click", trusted(close));
    ui.send.addEventListener("click", trusted(onSend));
    ui.mic.addEventListener("click", trusted(toggleMic));
    ui.call.addEventListener("click", trusted(startCall));
    ui.hang.addEventListener("click", trusted(endCall));
    ui.card.addEventListener("pointerdown", trusted(startDrag));
    ui.card.addEventListener("pointermove", onDrag);
    ui.card.addEventListener("pointerup", endDrag);
    ui.card.addEventListener("pointercancel", endDrag);
    ui.input.addEventListener("input", () => {
      grow();
      paint();
    });
    ui.input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (!event.isTrusted) return;
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        onSend();
      }
    });
    ui.input.addEventListener("keyup", (event) => event.stopPropagation());
    ui.input.addEventListener("keypress", (event) => event.stopPropagation());
  }

  function close() {
    localPhase = null;
    void send({ type: "widget-close" });
  }

  function grow() {
    ui.input.style.height = "auto";
    ui.input.style.height = `${Math.min(ui.input.scrollHeight, 90)}px`;
  }

  function size() {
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
      localPhase = null;
      if (ui) {
        ui.root.classList.remove("on");
        stopCore?.();
        stopCore = null;
      }
      return;
    }
    if (!ui) build();
    ui.root.classList.toggle("call", inCall());
    ui.root.classList.add("on");
    if (!stopCore) stopCore = startCore(ui.canvas, () => STATES[phase()] ?? "idle", () => levels);
    paint();
    if (wantListen) {
      wantListen = false;
      maybeListen();
    }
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

  let shown = "";

  function paintSay() {
    const current = phase();
    const last = [...thread.messages].reverse().find((message) => message.role === "jarvis" || message.role === "error");
    let key;
    let build;
    let tone = "";
    if (current === "working" || current === "thinking") {
      const label = thread.status.label || (current === "working" ? "Trabajando…" : "Pensando…");
      key = `live:${label}`;
      build = () => {
        const live = document.createElement("div");
        live.className = "live";
        live.innerHTML = "<i></i><span></span>";
        live.lastChild.textContent = label;
        return live;
      };
    } else if (current === "listening" || current === "transcribing") {
      const label = current === "listening" ? "Te escucho…" : "Entendiendo…";
      key = `soft:${label}`;
      tone = "soft";
      build = () => document.createTextNode(label);
    } else if (last) {
      key = `msg:${last.at}`;
      tone = last.role === "error" ? "err" : "";
      build = () => markdown(last.text);
    }
    if (key === shown) return;
    shown = key ?? "";
    ui.say.hidden = !key;
    ui.say.className = `say ${tone}`.trim();
    ui.say.replaceChildren();
    if (key) ui.say.append(build());
    ui.say.scrollTop = 0;
  }

  function paint() {
    if (!ui) return;
    const current = phase();
    const working = current === "working" || current === "thinking";
    paintSay();
    const typed = ui.input.value.trim().length > 0;
    ui.send.hidden = !(typed || working);
    ui.send.classList.toggle("stop", working && !typed);
    ui.send.innerHTML = icon(working && !typed ? "stop" : "send");
    ui.send.title = working && !typed ? "Frenar" : "Enviar";
    ui.mic.classList.toggle("on", current === "listening");
    ui.input.placeholder = working ? "Podés seguir escribiendo…" : "Escribile a JARVIS…";
    place(false);
  }

  function save(change) {
    local = { ...local, ...change };
    void chrome.storage.local.set({ widget: local }).catch(() => undefined);
    applyLocal();
  }

  function startDrag(event) {
    if (event.target instanceof Element && event.target.closest("textarea,button,.say a")) return;
    dragging = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: chat.placeWidget(local.pos, { width: innerWidth, height: innerHeight }, size()), moved: false, onOrb: event.target instanceof Element && Boolean(event.target.closest(".orb")) };
    ui.card.setPointerCapture(event.pointerId);
  }

  function onDrag(event) {
    if (!dragging || event.pointerId !== dragging.id) return;
    const dx = event.clientX - dragging.x;
    const dy = event.clientY - dragging.y;
    if (!dragging.moved && Math.hypot(dx, dy) < DRAG_PX) return;
    dragging.moved = true;
    ui.root.classList.add("dragging");
    ui.root.classList.remove("settle");
    local = { ...local, pos: chat.positionFrom({ x: dragging.origin.x + dx, y: dragging.origin.y + dy }, { width: innerWidth, height: innerHeight }, size()) };
    place(false);
  }

  function endDrag(event) {
    if (!dragging || event.pointerId !== dragging.id) return;
    const { moved, onOrb: orb } = dragging;
    dragging = null;
    ui.root.classList.remove("dragging");
    if (moved) save({});
    else if (orb) onOrb();
  }

  function onOrb() {
    const current = phase();
    if (current === "speaking") void send({ type: "play-stop" });
    else if (current === "listening") void finishListening();
    else if (current === "working" || current === "thinking") void send({ type: "chat-stop" });
  }

  async function onSend() {
    const current = phase();
    const text = ui.input.value.trim();
    if (current === "listening") return finishListening();
    if ((current === "working" || current === "thinking") && !text) return send({ type: "chat-stop" });
    if (!text || current === "transcribing") return undefined;
    return submit(text, false);
  }

  async function submit(text, spoken) {
    ui.input.value = "";
    grow();
    await send({ type: "play-stop" });
    const reply = await send({ type: "chat-send", text, spoken, screen: true });
    if (reply?.error) await send({ type: "chat-error", text: reply.error });
  }

  function maybeListen() {
    if (!ui || !local.open || listenBusy || phase() !== "idle" || document.visibilityState !== "visible") return;
    listenBusy = true;
    void toggleMic().finally(() => {
      listenBusy = false;
    });
  }

  async function toggleMic() {
    const current = phase();
    if (current === "listening") return finishListening();
    if (current !== "idle") return undefined;
    await send({ type: "play-stop" });
    const started = await send({ type: "voice-start" });
    if (!started?.ok) {
      localPhase = null;
      await send({ type: "chat-error", text: started?.error ?? "No pude usar el micrófono." });
      if (inCall()) await endCall();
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
      if (inCall()) {
        if (reply?.error && !/entend|escuch/i.test(reply.error)) {
          await send({ type: "chat-error", text: reply.error });
          await endCall();
        } else if (++emptyTurns >= 4) {
          await send({ type: "chat-error", text: "Corté la llamada: no te escuché en un rato." });
          await endCall();
        } else setTimeout(() => ui && local.open && inCall() && phase() === "idle" && maybeListen(), 400);
        return;
      }
      if (reply?.error) await send({ type: "chat-error", text: reply.error });
      return;
    }
    emptyTurns = 0;
    paint();
    await submit(reply.text, true);
  }

  async function startCall() {
    localPhase = null;
    await send({ type: "voice-cancel" });
    save({ prefs: { call: true } });
    const started = await send({ type: "call-start" });
    if (started?.error) {
      save({ prefs: { call: false } });
      await send({ type: "chat-error", text: started.error });
    }
  }

  async function endCall() {
    save({ prefs: { call: false } });
    localPhase = null;
    await send({ type: "voice-cancel" });
    await send({ type: "chat-stop" });
    paint();
  }

  function paintUpdate(info) {
    ui.update.replaceChildren();
    ui.update.hidden = !info;
    if (!info) return;
    ui.update.append(`Hay una versión nueva (${info.version}).`);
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

  const merge = (stored) => ({ open: Boolean(stored?.open), pos: stored?.pos ?? chat.DEFAULT_POSITION, prefs: { call: Boolean(stored?.prefs?.call) } });

  async function start() {
    local = merge((await chrome.storage.local.get("widget").catch(() => ({}))).widget);
    thread = (await chrome.storage.session.get("thread").catch(() => ({}))).thread ?? thread;
    applyLocal();
    if (local.open) void send({ type: "update" }).then((answer) => ui && answer?.update && paintUpdate(answer.update));
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes.thread) {
      thread = changes.thread.newValue ?? chat.emptyThread();
      if (local.open && ui) paint();
      const now = thread.status.phase;
      if (inCall() && now === "idle" && lastPhase !== "idle") setTimeout(maybeListen, 700);
      lastPhase = now;
      return;
    }
    if (area !== "local") return;
    if (changes.widget && !dragging) {
      local = merge(changes.widget.newValue);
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
        if (inCall()) maybeListen();
        break;
      case "listen-now":
        wantListen = true;
        if (ui && local.open) {
          wantListen = false;
          maybeListen();
        }
        break;
      default:
    }
    return false;
  });

  addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || !event.isTrusted || !ui || !local.open) return;
      if (inCall() || event.composedPath().includes(host)) close();
    },
    true,
  );
  addEventListener("resize", () => place(true));
  void start();
})();
