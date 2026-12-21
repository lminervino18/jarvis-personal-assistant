(async () => {
  if (window.top !== window || window.__jarvisAgent) return;
  window.__jarvisAgent = true;
  const { pageText } = await import(chrome.runtime.getURL("lib/actions.js"));

  const INTERACTIVE =
    'a[href], button, input, textarea, select, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [contenteditable="true"], [contenteditable=""]';
  const MOVE_MS = 620;
  const IDLE_OFF_MS = 90_000;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const CSS = `
*{box-sizing:border-box}
:host{all:initial}
.layer{position:fixed;inset:0;z-index:2147483646;pointer-events:none;font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif}
.glow{position:absolute;inset:0;opacity:0;transition:opacity .6s ease;box-shadow:inset 0 0 0 2px rgba(70,227,255,.8),inset 0 0 70px rgba(70,227,255,.3),inset 0 0 160px rgba(43,140,255,.16);animation:breathe 3.2s ease-in-out infinite}
.glow.on{opacity:1}
@keyframes breathe{50%{box-shadow:inset 0 0 0 2px rgba(70,227,255,.55),inset 0 0 100px rgba(70,227,255,.38),inset 0 0 200px rgba(43,140,255,.2)}}
.pill{position:absolute;left:50%;top:14px;transform:translate(-50%,-14px);opacity:0;display:flex;align-items:center;gap:8px;max-width:min(520px,calc(100vw - 32px));padding:7px 14px;border-radius:999px;background:rgba(8,14,24,.92);border:1px solid rgba(70,227,255,.4);color:#dff6ff;box-shadow:0 8px 30px rgba(0,0,0,.4),0 0 24px rgba(70,227,255,.2);transition:opacity .35s ease,transform .5s cubic-bezier(.16,1,.3,1)}
.pill.on{opacity:1;transform:translate(-50%,0)}
.pill i{flex:none;width:8px;height:8px;border-radius:50%;background:#46e3ff;box-shadow:0 0 10px #46e3ff;animation:pulse 1.2s ease-in-out infinite}
@keyframes pulse{50%{transform:scale(.55);opacity:.55}}
.pill span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.cursor{position:absolute;left:0;top:0;width:28px;height:28px;opacity:0;will-change:transform;transition:transform ${MOVE_MS}ms cubic-bezier(.22,1,.36,1),opacity .3s ease}
.cursor.show{opacity:1}
.cursor svg{width:28px;height:28px;display:block;filter:drop-shadow(0 0 8px rgba(70,227,255,.9)) drop-shadow(0 2px 3px rgba(0,0,0,.5))}
.cursor b{position:absolute;left:22px;top:20px;max-width:240px;padding:4px 10px;border-radius:10px;background:rgba(8,14,24,.92);border:1px solid rgba(70,227,255,.4);color:#dff6ff;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transform-origin:left top;animation:tag .3s ease both}
.cursor b:empty{display:none}
@keyframes tag{from{opacity:0;transform:scale(.85)}}
.ring{position:absolute;left:0;top:0;border:2px solid #46e3ff;border-radius:10px;box-shadow:0 0 26px rgba(70,227,255,.65),inset 0 0 18px rgba(70,227,255,.25);opacity:0;transition:opacity .25s ease}
.ring.show{opacity:1}
.ripple{position:absolute;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;border:2px solid #46e3ff;animation:ripple .65s ease-out forwards}
@keyframes ripple{to{transform:scale(4.2);opacity:0}}
@media(prefers-reduced-motion:reduce){.glow{animation:none}.cursor{transition:none}.ripple{animation-duration:.01s}}
`;

  let host = null;
  let parts = null;
  let offTimer = 0;
  let spot = null;

  function layer() {
    if (parts) return parts;
    host = document.createElement("div");
    host.style.cssText = "all:initial";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>${CSS}</style>
<div class="layer">
  <div class="glow"></div>
  <div class="pill"><i></i><span></span></div>
  <div class="ring"></div>
  <div class="cursor"><svg viewBox="0 0 28 28"><path d="M5 3l17 9.5-7.4 2.1L11 22 5 3z" fill="#46e3ff" stroke="#eafcff" stroke-width="1.6" stroke-linejoin="round"/></svg><b></b></div>
</div>`;
    document.documentElement.append(host);
    parts = {
      shadow,
      layer: shadow.querySelector(".layer"),
      glow: shadow.querySelector(".glow"),
      pill: shadow.querySelector(".pill"),
      pillText: shadow.querySelector(".pill span"),
      ring: shadow.querySelector(".ring"),
      cursor: shadow.querySelector(".cursor"),
      tag: shadow.querySelector(".cursor b"),
    };
    return parts;
  }

  function mark(on, label) {
    clearTimeout(offTimer);
    if (!on && !parts) return;
    const ui = layer();
    ui.glow.classList.toggle("on", on);
    ui.pill.classList.toggle("on", on);
    if (on) {
      if (label) ui.pillText.textContent = label;
      offTimer = setTimeout(() => mark(false), IDLE_OFF_MS);
    } else {
      ui.cursor.classList.remove("show");
      ui.ring.classList.remove("show");
      spot = null;
    }
  }

  async function moveCursor(x, y, label) {
    const ui = layer();
    ui.tag.textContent = label ? label.slice(0, 80) : "";
    if (!spot) {
      ui.cursor.style.transition = "none";
      ui.cursor.style.transform = `translate(${innerWidth * 0.5}px, ${innerHeight * 0.62}px)`;
      void ui.cursor.offsetWidth;
      ui.cursor.style.transition = "";
    }
    ui.cursor.classList.add("show");
    ui.cursor.style.transform = `translate(${x - 4}px, ${y - 3}px)`;
    spot = { x, y };
    await sleep(MOVE_MS);
  }

  function highlight(box) {
    const ui = layer();
    const pad = 4;
    Object.assign(ui.ring.style, { left: `${box.left - pad}px`, top: `${box.top - pad}px`, width: `${box.width + pad * 2}px`, height: `${box.height + pad * 2}px` });
    ui.ring.classList.add("show");
    setTimeout(() => ui.ring.classList.remove("show"), 1100);
  }

  function ripple(x, y) {
    const dot = document.createElement("div");
    dot.className = "ripple";
    dot.style.left = `${x}px`;
    dot.style.top = `${y}px`;
    layer().layer.append(dot);
    setTimeout(() => dot.remove(), 700);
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

  function snapshot(withText) {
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
        href: element.tagName === "A" ? (element.href ?? "").slice(0, 300) : "",
      });
    }
    return {
      url: location.href,
      title: document.title,
      elements,
      text: withText ? pageText(document.body?.innerText ?? "", 9000) : "",
      selection: String(getSelection() ?? "").slice(0, 4000),
    };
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

  async function typeInto(element, text) {
    element.focus();
    if (text.length > 80 || element.isContentEditable) {
      writeValue(element, text);
      return;
    }
    for (let count = 1; count <= text.length; count += 1) {
      writeValue(element, text.slice(0, count));
      await sleep(Math.max(12, Math.round(900 / text.length)));
    }
  }

  async function perform(action, label) {
    clearTimeout(offTimer);
    offTimer = setTimeout(() => mark(false), IDLE_OFF_MS);
    if (action.type === "scroll") {
      layer().tag.textContent = label ? label.slice(0, 80) : "";
      window.scrollBy({ top: action.dy, behavior: "smooth" });
      await sleep(500);
      return "hecho";
    }
    const element = document.querySelector(`[data-jarvis-id="${action.id}"]`);
    if (!element) return "ese elemento ya no está";
    element.scrollIntoView({ block: "center", inline: "center" });
    await sleep(160);
    const box = element.getBoundingClientRect();
    const x = box.left + Math.min(box.width / 2, 120);
    const y = box.top + Math.min(box.height / 2, 28);
    await moveCursor(x, y, label);
    highlight(box);
    if (action.type === "click") {
      ripple(x, y);
      await sleep(180);
      element.click();
      return "hecho";
    }
    if (/password|cc-|one-time-code/i.test(`${element.type} ${element.autocomplete}`) || /cvv|cvc|card|tarjeta|otp/i.test(`${element.name} ${element.id}`)) return "no escribo contraseñas, tarjetas ni códigos";
    await typeInto(element, action.text);
    if (action.submit) {
      await sleep(200);
      for (const name of ["keydown", "keypress", "keyup"]) element.dispatchEvent(new KeyboardEvent(name, { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      element.form?.requestSubmit?.();
    }
    return "hecho";
  }

  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    switch (message.type) {
      case "agent-ping":
        respond({ ok: true });
        break;
      case "snapshot":
        respond(snapshot(Boolean(message.withText)));
        break;
      case "perform":
        void perform(message.action, message.label).then((result) => respond({ result }));
        return true;
      case "mark":
        mark(Boolean(message.on), message.label);
        respond({ ok: true });
        break;
      default:
    }
    return false;
  });
})();
