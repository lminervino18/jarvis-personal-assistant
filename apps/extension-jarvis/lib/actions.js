export const MAX_STEPS = 150;
const REPEAT_LIMIT = 3;
const SCROLL_REPEAT_LIMIT = 6;

export function describeAction(action) {
  switch (action.type) {
    case "click":
      return `clic en [${action.id}]`;
    case "type":
      return `escribir «${String(action.text).slice(0, 60)}» en [${action.id}]${action.submit ? " y Enter" : ""}`;
    case "select":
      return `elegir «${String(action.option).slice(0, 60)}» en [${action.id}]`;
    case "key":
      return `apretar ${action.key}${action.id != null ? ` en [${action.id}]` : ""}`;
    case "hover":
      return `pasar el mouse por [${action.id}]`;
    case "scroll":
      return action.dy >= 0 ? "bajar la página" : "subir la página";
    case "goto":
      return `abrir ${action.url}`;
    case "open":
      return `abrir en otra pestaña ${action.url}`;
    case "switch":
      return `pasar a la pestaña ${action.n}`;
    case "back":
      return "volver atrás";
    case "wait":
      return "esperar";
    case "done":
      return "terminar";
    default:
      return "preguntar";
  }
}

export function isHttpUrl(value) {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

export function pageText(raw, limit = 14000) {
  return raw.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, limit);
}

export function isRepeating(keys) {
  const last = keys[keys.length - 1];
  if (last === undefined) return false;
  const limit = last.startsWith('{"type":"scroll"') ? SCROLL_REPEAT_LIMIT : REPEAT_LIMIT;
  return keys.length >= limit && keys.slice(-limit).every((key) => key === last);
}
