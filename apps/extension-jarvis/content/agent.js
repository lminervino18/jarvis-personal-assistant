(async () => {
  if (window.top !== window || window.__jarvisAgent) return;
  window.__jarvisAgent = true;
  const { pageText } = await import(chrome.runtime.getURL("lib/actions.js"));

  const INTERACTIVE =
    'a[href], button, input, textarea, select, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [contenteditable="true"], [contenteditable=""]';
  const EXTRA =
    '[role="option"], [role="combobox"], [role="listbox"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="radio"], [role="treeitem"], [role="searchbox"], [role="textbox"], [role="slider"], [role="spinbutton"], [role="gridcell"][tabindex], label[for], [aria-haspopup], [onclick], [tabindex="0"], input:not([type="hidden"]), video[controls]';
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

  const registry = new Map();
  const offsets = new WeakMap();
  const SCAN_LIMIT = 6000;
  const MAX_ELEMENTS = 140;
  const MODAL = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
  const AREAS = [
    ['dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]', "diálogo"],
    ['[role="listbox"], [role="menu"], [role="menubar"]', "menú o lista"],
    ['nav, [role="navigation"]', "navegación"],
    ['header, [role="banner"]', "encabezado"],
    ['footer, [role="contentinfo"]', "pie"],
    ['aside, [role="complementary"]', "lateral"],
    ["form", "formulario"],
  ];

  function frameOffset(element) {
    return offsets.get(element) ?? { x: 0, y: 0 };
  }

  function scan(root, found, origin, depth) {
    const all = root.querySelectorAll("*");
    for (let index = 0; index < all.length && found.seen < SCAN_LIMIT; index += 1) {
      const element = all[index];
      found.seen += 1;
      if (element.shadowRoot && depth < 6) scan(element.shadowRoot, found, origin, depth + 1);
      if (element.tagName === "IFRAME" && depth < 3) {
        try {
          const inner = element.contentDocument;
          const box = element.getBoundingClientRect();
          if (inner?.body && box.width > 20 && box.height > 20) scan(inner, found, { x: origin.x + box.left, y: origin.y + box.top }, depth + 1);
        } catch {
          continue;
        }
      }
      if (isCandidate(element)) {
        offsets.set(element, origin);
        found.list.push(element);
      }
    }
  }

  function isCandidate(element) {
    if (element.matches(INTERACTIVE) || element.matches(EXTRA)) return true;
    if (element.tagName === "DIV" || element.tagName === "SPAN" || element.tagName === "LI" || element.tagName === "IMG" || element.tagName === "svg") {
      if (element.hasAttribute("onclick") || element.hasAttribute("tabindex") && element.tabIndex >= 0) return true;
      const box = element.getBoundingClientRect();
      if (box.width < 6 || box.height < 6 || box.bottom < 0 || box.top > innerHeight * 1.6) return false;
      const style = getComputedStyle(element);
      if (style.cursor !== "pointer") return false;
      const parent = element.parentElement;
      return !parent || getComputedStyle(parent).cursor !== "pointer";
    }
    return false;
  }

  function visible(element) {
    const box = element.getBoundingClientRect();
    if (box.width < 4 || box.height < 4) return false;
    const style = getComputedStyle(element);
    if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0 || style.pointerEvents === "none") return false;
    const shift = frameOffset(element);
    const top = box.top + shift.y;
    return box.bottom + shift.y > 0 && box.right + shift.x > 0 && top < innerHeight * 1.6 && box.left + shift.x < innerWidth;
  }

  function textOf(element) {
    return (element?.textContent ?? "").replace(/\s+/g, " ").trim();
  }

  function labelOf(element) {
    const root = element.getRootNode();
    const named = (element.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .map((id) => textOf(root.getElementById?.(id)))
      .join(" ")
      .trim();
    const field = element.labels?.length ? textOf(element.labels[0]) : "";
    const icon = textOf(element.querySelector?.("title")) || element.querySelector?.("img[alt]")?.getAttribute("alt") || "";
    const own = element.getAttribute("aria-label") || named || element.innerText || field || element.placeholder || element.title || element.alt || icon || element.name || (element.type === "submit" ? element.value : "") || "";
    return own.replace(/\s+/g, " ").trim().slice(0, 100);
  }

  function stateOf(element) {
    const parts = [];
    const expanded = element.getAttribute("aria-expanded");
    if (expanded) parts.push(expanded === "true" ? "abierto" : "cerrado");
    if (element.checked === true || element.getAttribute("aria-checked") === "true") parts.push("marcado");
    if (element.getAttribute("aria-selected") === "true" || element.getAttribute("aria-current")) parts.push("elegido");
    if (element.getAttribute("aria-pressed") === "true") parts.push("activado");
    if (element.required || element.getAttribute("aria-required") === "true") parts.push("obligatorio");
    if (element.getAttribute("aria-disabled") === "true") parts.push("desactivado");
    if (element.readOnly) parts.push("solo lectura");
    return parts.join(", ");
  }

  function areaOf(element) {
    for (const [selector, name] of AREAS) if (element.closest(selector)) return name;
    return "";
  }

  function optionsOf(element) {
    if (element.tagName !== "SELECT") return "";
    return [...element.options]
      .slice(0, 40)
      .map((option) => `${option.selected ? "✓" : ""}${option.textContent.replace(/\s+/g, " ").trim().slice(0, 50)}`)
      .join(" | ")
      .slice(0, 590);
  }

  function valueOf(element, type) {
    if (type === "password") return "";
    if (type === "checkbox" || type === "radio") return element.checked ? "marcado" : "sin marcar";
    if (element.tagName === "SELECT") return (element.selectedOptions[0]?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
    if (element.isContentEditable) return textOf(element).slice(0, 100);
    return "value" in element ? String(element.value ?? "").slice(0, 100) : "";
  }

  function snapshot(withText) {
    registry.clear();
    const found = { list: [], seen: 0 };
    scan(document, found, { x: 0, y: 0 }, 0);
    const modal = [...document.querySelectorAll(MODAL)].some((node) => visible(node));
    const ranked = found.list
      .map((element, order) => ({ element, order }))
      .filter(({ element }) => visible(element) && !element.disabled)
      .map((entry) => {
        const box = entry.element.getBoundingClientRect();
        const inView = box.top + frameOffset(entry.element).y < innerHeight && box.bottom + frameOffset(entry.element).y > 0;
        const inModal = modal && Boolean(entry.element.closest(MODAL));
        return { ...entry, rank: (inModal ? 0 : 2) + (inView ? 0 : 1) };
      })
      .sort((left, right) => left.rank - right.rank || left.order - right.order)
      .slice(0, MAX_ELEMENTS)
      .sort((left, right) => left.order - right.order);
    const elements = ranked.map(({ element }, id) => {
      registry.set(id, element);
      const type = element.tagName === "INPUT" ? element.type : "";
      return {
        id,
        tag: element.tagName.toLowerCase(),
        role: element.getAttribute("role") ?? "",
        label: labelOf(element),
        type,
        value: valueOf(element, type),
        href: element.tagName === "A" ? (element.href ?? "").slice(0, 300) : "",
        state: stateOf(element),
        options: optionsOf(element),
        area: areaOf(element),
      };
    });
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
      element.ownerDocument.execCommand("selectAll");
      element.ownerDocument.execCommand("insertText", false, text);
      return;
    }
    const view = element.ownerDocument.defaultView ?? window;
    const proto = element.tagName === "TEXTAREA" ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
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

  function settle(quietMs = 280, maxMs = 1600) {
    return new Promise((resolve) => {
      let quiet = setTimeout(done, quietMs);
      const limit = setTimeout(done, maxMs);
      const observer = new MutationObserver(() => {
        clearTimeout(quiet);
        quiet = setTimeout(done, quietMs);
      });
      observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true });
      function done() {
        clearTimeout(quiet);
        clearTimeout(limit);
        observer.disconnect();
        resolve();
      }
    });
  }

  function pointerEvents(element, names, x, y) {
    for (const name of names) {
      const Kind = name.startsWith("pointer") ? PointerEvent : MouseEvent;
      element.dispatchEvent(new Kind(name, { bubbles: true, cancelable: true, composed: true, view: element.ownerDocument.defaultView, clientX: x, clientY: y, button: 0, buttons: name.endsWith("down") ? 1 : 0, pointerType: "mouse", isPrimary: true }));
    }
  }

  function scrollable(element) {
    for (let node = element; node && node !== document.body; node = node.parentElement ?? node.getRootNode().host) {
      const style = getComputedStyle(node);
      if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 8) return node;
    }
    return null;
  }

  function biggestScroller() {
    if (document.documentElement.scrollHeight > innerHeight + 24) return null;
    let best = null;
    let area = 0;
    for (const element of document.querySelectorAll("*")) {
      if (element.scrollHeight <= element.clientHeight + 24 || !/(auto|scroll)/.test(getComputedStyle(element).overflowY)) continue;
      const box = element.getBoundingClientRect();
      const size = box.width * box.height;
      if (size > area && box.bottom > 0 && box.top < innerHeight) {
        best = element;
        area = size;
      }
    }
    return best;
  }

  async function doScroll(action, label) {
    layer().tag.textContent = label ? label.slice(0, 80) : "";
    const target = action.id != null && registry.get(action.id) ? scrollable(registry.get(action.id)) : biggestScroller();
    const before = target ? target.scrollTop : window.scrollY;
    if (target) target.scrollBy({ top: action.dy, behavior: "smooth" });
    else window.scrollBy({ top: action.dy, behavior: "smooth" });
    await sleep(550);
    const after = target ? target.scrollTop : window.scrollY;
    if (Math.abs(after - before) < 2) return action.dy > 0 ? "no se movió: ya está al final" : "no se movió: ya está arriba";
    await settle(200, 900);
    return "hecho";
  }

  function optionMatch(select, wanted) {
    const norm = (value) => value.replace(/\s+/g, " ").trim().toLowerCase();
    const target = norm(wanted);
    const options = [...select.options];
    return (
      options.find((option) => norm(option.textContent) === target || norm(option.value) === target) ??
      options.find((option) => norm(option.textContent).startsWith(target)) ??
      options.find((option) => norm(option.textContent).includes(target))
    );
  }

  function chooseOption(element, wanted) {
    if (element.tagName !== "SELECT") return "no es un desplegable nativo: abrilo con clic y elegí su opción";
    const option = optionMatch(element, wanted);
    if (!option) return `esa opción no está; hay: ${[...element.options].slice(0, 25).map((item) => item.textContent.trim()).join(" | ")}`;
    const view = element.ownerDocument.defaultView ?? window;
    Object.getOwnPropertyDescriptor(view.HTMLSelectElement.prototype, "value").set.call(element, option.value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return `elegida «${option.textContent.trim().slice(0, 60)}»`;
  }

  function deepActive() {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    if (active?.tagName === "IFRAME") {
      try {
        active = active.contentDocument?.activeElement ?? active;
      } catch {
        return active;
      }
    }
    return active && active !== document.body ? active : document.body;
  }

  function pressKey(target, key, focusOnly = false) {
    const codes = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Space: 32, Backspace: 8 };
    const text = key === "Space" ? " " : key;
    const init = { key: text, code: key === "Space" ? "Space" : key, keyCode: codes[key], which: codes[key], bubbles: true, cancelable: true, composed: true };
    const allowed = target.dispatchEvent(new KeyboardEvent("keydown", init));
    target.dispatchEvent(new KeyboardEvent("keypress", init));
    target.dispatchEvent(new KeyboardEvent("keyup", init));
    if (!allowed) return;
    const tag = target.tagName;
    const pressable = !focusOnly && tag === "BUTTON" || tag === "A" || tag === "SUMMARY" || /^(button|link|menuitem|option|tab|checkbox|switch)$/.test(target.getAttribute?.("role") ?? "");
    if ((key === "Enter" && pressable) || (key === "Space" && (pressable || target.type === "checkbox" || target.type === "radio"))) target.click();
    else if (key === "Enter" && (tag === "INPUT" || tag === "TEXTAREA")) target.form?.requestSubmit?.();
    else if (key === "Backspace" && (tag === "INPUT" || tag === "TEXTAREA")) writeValue(target, target.value.slice(0, -1));
    else if (tag === "SELECT" && (key === "ArrowDown" || key === "ArrowUp")) {
      target.selectedIndex = Math.min(Math.max(target.selectedIndex + (key === "ArrowDown" ? 1 : -1), 0), target.options.length - 1);
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (key === "Tab") {
      const list = [...registry.values()];
      const next = list[list.indexOf(target) + 1] ?? list[0];
      next?.focus();
    }
  }

  async function perform(action, label) {
    clearTimeout(offTimer);
    offTimer = setTimeout(() => mark(false), IDLE_OFF_MS);
    if (action.type === "scroll") return doScroll(action, label);
    if (action.type === "key" && action.id == null) {
      pressKey(deepActive(), action.key, true);
      await settle();
      return "hecho";
    }
    const element = registry.get(action.id);
    if (!element || !element.isConnected) return "ese elemento ya no está";
    element.scrollIntoView({ block: "center", inline: "center" });
    await sleep(160);
    const box = element.getBoundingClientRect();
    const shift = frameOffset(element);
    const x = box.left + Math.min(box.width / 2, 120);
    const y = box.top + Math.min(box.height / 2, 28);
    await moveCursor(x + shift.x, y + shift.y, label);
    highlight({ left: box.left + shift.x, top: box.top + shift.y, width: box.width, height: box.height });
    if (action.type === "hover") {
      pointerEvents(element, ["pointerover", "mouseover", "pointerenter", "mouseenter", "pointermove", "mousemove"], x, y);
      await settle();
      return "hecho";
    }
    if (action.type === "click") {
      ripple(x + shift.x, y + shift.y);
      await sleep(160);
      if (element.tagName === "SELECT") return "es un desplegable nativo: usá la acción select con el texto de la opción";
      if (element.type === "file") return "no puedo elegir archivos";
      pointerEvents(element, ["pointerover", "mouseover", "pointermove", "mousemove", "pointerdown", "mousedown"], x, y);
      element.focus?.({ preventScroll: true });
      pointerEvents(element, ["pointerup", "mouseup"], x, y);
      element.click();
      await settle();
      return "hecho";
    }
    if (action.type === "select") {
      const result = chooseOption(element, action.option);
      await settle(200, 900);
      return result;
    }
    if (action.type === "key") {
      element.focus?.({ preventScroll: true });
      pressKey(element, action.key);
      await settle();
      return "hecho";
    }
    if (/password|cc-|one-time-code/i.test(`${element.type} ${element.autocomplete}`) || /cvv|cvc|card|tarjeta|otp/i.test(`${element.name} ${element.id}`)) return "no escribo contraseñas, tarjetas ni códigos";
    if (element.tagName === "SELECT") return "es un desplegable nativo: usá la acción select con el texto de la opción";
    await typeInto(element, action.text);
    if (action.submit) {
      await sleep(200);
      pressKey(element, "Enter");
    }
    await settle(200, 1000);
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
