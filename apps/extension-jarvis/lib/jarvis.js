export function normalizeAddress(address) {
  let url;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
  return url.origin;
}

export async function ping(fetchImpl, base, token) {
  const response = await fetchImpl(`${base}/api/extension/ping`, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(response.status === 401 ? "La clave no sirve." : "JARVIS no contestó bien.");
  return response.json();
}

export function plainSpeech(text) {
  return text
    .replace(/\*\*/g, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/https?:\/\/\S+/g, "el enlace")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);
}
