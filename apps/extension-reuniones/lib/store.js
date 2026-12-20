const NAME = "jarvis-meetings";

function wrap(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function done(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

let opened;

export function openStore() {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("meetings", { keyPath: "clientId" });
      db.createObjectStore("segments", { keyPath: ["clientId", "seq"] });
      db.createObjectStore("chunks", { keyPath: ["clientId", "n"] });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opened;
}

const range = (clientId) => IDBKeyRange.bound([clientId, 0], [clientId, Number.MAX_SAFE_INTEGER]);

export async function saveMeeting(meeting) {
  const db = await openStore();
  const transaction = db.transaction("meetings", "readwrite");
  transaction.objectStore("meetings").put(meeting);
  await done(transaction);
}

export async function getMeeting(clientId) {
  const db = await openStore();
  return wrap(db.transaction("meetings").objectStore("meetings").get(clientId));
}

export async function listMeetings() {
  const db = await openStore();
  const all = await wrap(db.transaction("meetings").objectStore("meetings").getAll());
  return all.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function saveSegments(clientId, segments) {
  const db = await openStore();
  const transaction = db.transaction("segments", "readwrite");
  for (const segment of segments) transaction.objectStore("segments").put({ ...segment, clientId });
  await done(transaction);
}

export async function getSegments(clientId) {
  const db = await openStore();
  const rows = await wrap(db.transaction("segments").objectStore("segments").getAll(range(clientId)));
  return rows.map(({ seq, at, speaker, text }) => ({ seq, at, speaker, text }));
}

export async function saveChunk(clientId, n, blob) {
  const db = await openStore();
  const transaction = db.transaction("chunks", "readwrite");
  transaction.objectStore("chunks").put({ clientId, n, blob });
  await done(transaction);
}

export async function* chunksOf(clientId) {
  const db = await openStore();
  let key = null;
  for (;;) {
    const bounds = key ? IDBKeyRange.bound(key, [clientId, Number.MAX_SAFE_INTEGER], true) : range(clientId);
    const rows = await wrap(db.transaction("chunks").objectStore("chunks").getAll(bounds, 8));
    if (rows.length === 0) return;
    for (const row of rows) yield row.blob;
    const last = rows[rows.length - 1];
    key = [clientId, last.n];
  }
}

export async function deleteMeeting(clientId) {
  const db = await openStore();
  const transaction = db.transaction(["meetings", "segments", "chunks"], "readwrite");
  transaction.objectStore("meetings").delete(clientId);
  transaction.objectStore("segments").delete(range(clientId));
  transaction.objectStore("chunks").delete(range(clientId));
  await done(transaction);
}
