export const MAX_STEPS = 20;

export function describeAction(action) {
  switch (action.type) {
    case "click":
      return `clic en [${action.id}]`;
    case "type":
      return `escribir «${String(action.text).slice(0, 60)}» en [${action.id}]${action.submit ? " y Enter" : ""}`;
    case "scroll":
      return action.dy >= 0 ? "bajar la página" : "subir la página";
    case "goto":
      return `abrir ${action.url}`;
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
