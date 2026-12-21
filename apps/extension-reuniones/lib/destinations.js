const SEGMENT_BATCH = 400;
const MIN_PART_BYTES = 8 * 1024 * 1024;
const MAX_ATTEMPTS = 4;

export class UploadError extends Error {}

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

export async function* groupParts(pieces, minBytes = MIN_PART_BYTES) {
  let batch = [];
  let size = 0;
  for await (const piece of pieces) {
    batch.push(piece);
    size += piece.size;
    if (size >= minBytes) {
      yield new Blob(batch, { type: "video/webm" });
      batch = [];
      size = 0;
    }
  }
  if (batch.length > 0) yield new Blob(batch, { type: "video/webm" });
}

async function request(fetchImpl, base, token, path, init, expected, attempts = MAX_ATTEMPTS) {
  let lastError = "sin conexión";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(`${base}${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } });
      if (expected.includes(response.status)) return response;
      if (response.status === 401) throw new UploadError("La clave ya no sirve. Creá otra y pegala en las opciones.");
      if (response.status >= 400 && response.status < 500 && response.status !== 429) throw new UploadError(`El servidor rechazó el envío (${response.status}).`);
      lastError = `el servidor contestó ${response.status}`;
    } catch (error) {
      if (error instanceof UploadError) throw error;
      lastError = "sin conexión";
    }
    if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, attempt * 700));
  }
  throw new UploadError(`No pude enviar (${lastError}).`);
}

const json = (body) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export async function ping(fetchImpl, base, token) {
  const response = await request(fetchImpl, base, token, "/api/extension/ping", { method: "GET", headers: {} }, [200], 1);
  return response.json();
}

export async function uploadMeeting({ fetchImpl = fetch, base, token, meeting, segments, pieces, onProgress = () => undefined }) {
  const created = await request(
    fetchImpl,
    base,
    token,
    "/api/extension/meetings",
    json({
      clientId: meeting.clientId,
      title: meeting.title,
      code: meeting.code ?? null,
      startedAt: meeting.startedAt,
      endedAt: meeting.endedAt,
      hasVideo: meeting.hasVideo,
    }),
    [200, 201],
  );
  const { id } = await created.json();
  onProgress("Enviando la transcripción");
  for (let start = 0; start < segments.length; start += SEGMENT_BATCH) {
    await request(fetchImpl, base, token, `/api/extension/meetings/${id}/segments`, json({ segments: segments.slice(start, start + SEGMENT_BATCH) }), [200]);
  }
  let parts = 0;
  if (meeting.hasVideo) {
    for await (const part of groupParts(pieces)) {
      onProgress(`Enviando el video (parte ${parts + 1})`);
      await request(fetchImpl, base, token, `/api/extension/meetings/${id}/video?part=${parts}`, { method: "PUT", headers: { "content-type": "video/webm" }, body: part }, [200]);
      parts += 1;
    }
  }
  onProgress("Terminando");
  const done = await request(fetchImpl, base, token, `/api/extension/meetings/${id}/complete`, json({ parts }), [200]);
  return done.json();
}
