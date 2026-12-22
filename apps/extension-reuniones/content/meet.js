(async () => {
  const { CaptionTracker, blocksFromLeaves, meetCode } = await import(chrome.runtime.getURL("lib/captions.js"));
  const { loadSettings } = await import(chrome.runtime.getURL("lib/settings.js"));

  const LEAVE = 'button[aria-label*="leave call" i], button[aria-label*="salir de la llamada" i], button[aria-label*="abandonar la llamada" i], button[aria-label*="dejar la llamada" i]';
  const CAPTIONS_BUTTON = 'button[aria-label*="captions" i], button[aria-label*="subtítulos" i], button[aria-label*="subtitulos" i]';
  const CAPTIONS_REGION = '[role="region"][aria-label*="aption" i], [role="region"][aria-label*="ubt" i]';
  const CAPTIONS_SETTINGS = 'button[aria-label*="ettings" i], button[aria-label*="onfiguraci" i], button[aria-label*="juste" i]';
  const LANGUAGE_PICKER = '[role="combobox"], [role="listbox"], select';
  const SPANISH = /^\s*(espa(ñ|n)ol|spanish)/i;
  const LANGUAGE_TRIES = 15;
  const LEFT_AFTER_MS = 5000;

  let settings = await loadSettings();
  let tracker = new CaptionTracker(settings.selfName);
  let inCall = false;
  let lastSeenInCall = 0;
  let pending = [];
  let captionsTries = 0;
  let languageTries = 0;
  let languageDone = false;
  let toast;

  const send = (message) => chrome.runtime.sendMessage(message).catch(() => undefined);

  function say(text, ms = 12000) {
    if (!toast) {
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;left:16px;bottom:96px;z-index:2147483647";
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = '<style>div{font:14px system-ui,sans-serif;background:#0a1422;color:#dbe7f5;border:1px solid #2b6a94;border-radius:12px;padding:10px 14px;max-width:320px;box-shadow:0 8px 30px #0008}b{color:#7fd8ff}</style><div></div>';
      document.documentElement.append(host);
      toast = { host, box: shadow.querySelector("div"), timer: 0 };
    }
    toast.box.innerHTML = "<b>JARVIS</b> · ";
    toast.box.append(document.createTextNode(text));
    toast.host.style.display = "block";
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => (toast.host.style.display = "none"), ms);
  }

  function title() {
    const name = document.title.replace(/^Meet\s*[–-]\s*/i, "").trim();
    return name && name.toLowerCase() !== "meet" ? name : "";
  }

  function leaves(root) {
    const items = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.tagName === "IMG") items.push({ kind: "avatar" });
        continue;
      }
      if (node.parentElement?.closest('button, [role="button"]')) continue;
      const text = node.textContent.replace(/\s+/g, " ").trim();
      if (text) items.push({ kind: "text", text });
    }
    return items;
  }

  function readCaptions() {
    const region = document.querySelector(CAPTIONS_REGION);
    if (!region) return;
    const changed = tracker.ingest(blocksFromLeaves(leaves(region)), new Date());
    if (changed.length > 0) pending.push(...changed);
  }

  function flush() {
    if (pending.length === 0) return;
    const bySeq = new Map(pending.map((segment) => [segment.seq, segment]));
    pending = [];
    send({ type: "segments", segments: [...bySeq.values()] });
  }

  function ensureCaptions() {
    if (!settings.autoTranscribe || document.querySelector(CAPTIONS_REGION)) return;
    captionsTries += 1;
    const button = document.querySelector(CAPTIONS_BUTTON);
    if (button && button.getAttribute("aria-pressed") !== "true" && captionsTries <= 12) button.click();
    if (captionsTries === 12) say("No pude prender los subtítulos de Meet. Prendelos vos (botón CC) para que transcriba.");
  }

  function languageDialog() {
    return [...document.querySelectorAll('[role="dialog"]')].find((dialog) => /idioma|language/i.test(dialog.textContent));
  }

  function ensureSpanish() {
    if (languageDone || languageTries >= LANGUAGE_TRIES || !document.querySelector(CAPTIONS_REGION)) return;
    languageTries += 1;
    if (languageTries === LANGUAGE_TRIES) say("No pude poner los subtítulos en español. Elegí «Español» en la configuración de subtítulos de Meet.");
    const dialog = languageDialog();
    if (!dialog) {
      document.querySelector(`${CAPTIONS_REGION} ${CAPTIONS_SETTINGS}`)?.click();
      return;
    }
    const option = [...document.querySelectorAll('[role="option"]')].find((item) => SPANISH.test(item.textContent));
    if (option) {
      option.click();
      languageDone = true;
      setTimeout(() => languageDialog()?.querySelector('button[aria-label*="errar" i], button[aria-label*="lose" i]')?.click(), 600);
      return;
    }
    const picker = dialog.querySelector(LANGUAGE_PICKER);
    if (picker && picker.getAttribute("aria-expanded") !== "true") picker.click();
  }

  function joined() {
    inCall = true;
    tracker = new CaptionTracker(settings.selfName);
    captionsTries = 0;
    languageTries = 0;
    languageDone = false;
    send({ type: "call-joined", code: meetCode(location.pathname), title: title() });
    if (settings.autoTranscribe) say("Estoy transcribiendo esta reunión. Para grabar el video, tocá el ícono de JARVIS (o Alt+Shift+R).");
  }

  function left() {
    inCall = false;
    flush();
    send({ type: "call-left" });
  }

  setInterval(async () => {
    settings = await loadSettings();
    const present = Boolean(meetCode(location.pathname) && document.querySelector(LEAVE));
    if (present) lastSeenInCall = Date.now();
    if (present && !inCall) joined();
    if (!present && inCall && Date.now() - lastSeenInCall > LEFT_AFTER_MS) left();
    if (inCall) ensureCaptions();
    if (inCall && settings.autoTranscribe) ensureSpanish();
  }, 2000);

  setInterval(() => {
    if (inCall) readCaptions();
  }, 700);
  setInterval(flush, 2500);
  addEventListener("pagehide", () => {
    if (inCall) left();
  });
})();
