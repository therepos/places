// Captures waiting to reach the server. Shared with the service worker (public/sw.js).
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("travel", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("outbox", { keyPath: "id", autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run(mode, fn) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction("outbox", mode);
        const req = fn(tx.objectStore("outbox"));
        tx.oncomplete = () => resolve(req?.result);
        tx.onerror = () => reject(tx.error);
      })
  );
}

function newKey() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}-key`;
}

/** How long one tab may hold an entry while it uploads before others may retry it. */
export const CLAIM_MS = 90000;

export const outbox = {
  all: () => run("readonly", (s) => s.getAll()).catch(() => []),
  // `key` lets the server recognise a retry of the same capture and store it once.
  add: (entry) => run("readwrite", (s) => s.add({ words: "", created: Date.now(), key: newKey(), ...entry })),
  put: (entry) => run("readwrite", (s) => s.put(entry)),
  remove: (id) => run("readwrite", (s) => s.delete(id)),
  clear: () => run("readwrite", (s) => s.clear()).catch(() => {}),
};

export function toForm(entry) {
  const form = new FormData();
  for (const key of ["url", "title", "text", "words"]) form.append(key, entry[key] || "");
  if (entry.key) form.append("client_key", entry.key);
  if (entry.file) form.append("file", entry.file, entry.file.name || "shared-image");
  return form;
}
