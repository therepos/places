/* Travel service worker.
   1. Receives shares from other apps and queues them, so capture works offline.
   2. Keeps the app shell and photos available without a connection.
   API data is never cached here; the app keeps its own copy of your places. */
const SHELL = "travel-shell-v1";
const PHOTOS = "travel-photos-v1";
const KEEP = [SHELL, PHOTOS];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(["/", "/theme.js"])).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => !KEEP.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("travel", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("outbox", { keyPath: "id", autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function queueShare(request) {
  const form = await request.formData();
  const file = form.get("file");
  const entry = {
    url: String(form.get("url") || ""), title: String(form.get("title") || ""), text: String(form.get("text") || ""),
    words: "", created: Date.now(), key: self.crypto.randomUUID(),
    file: file && typeof file !== "string" && file.size ? file : null,
  };
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction("outbox", "readwrite");
    tx.objectStore("outbox").add(entry);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  return Response.redirect("/share?queued=1", 303);
}

async function cacheFirst(cacheName, request) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  if (hit) return hit;
  const resp = await fetch(request);
  if (resp.ok) cache.put(request, resp.clone());
  return resp;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.method === "POST" && url.pathname === "/share") {
    // If queueing fails, let the request through to the server instead.
    event.respondWith(queueShare(req.clone()).catch(() => fetch(req)));
    return;
  }
  if (req.method !== "GET") return;

  if (req.mode === "navigate") {
    if (url.pathname.startsWith("/api/")) return; // downloads go straight to the network
    event.respondWith(
      fetch(req).then((resp) => {
        if (resp.ok && (resp.headers.get("content-type") || "").includes("text/html")) {
          const copy = resp.clone();
          caches.open(SHELL).then((c) => c.put("/", copy));
        }
        return resp;
      }).catch(() => caches.match("/"))
    );
    return;
  }
  if (url.pathname === "/theme.js") { // fresh when online, still there when not
    event.respondWith(
      fetch(req).then((resp) => {
        if (resp.ok) { const copy = resp.clone(); caches.open(SHELL).then((c) => c.put(req, copy)); }
        return resp;
      }).catch(() => caches.match(req))
    );
    return;
  }
  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(cacheFirst(SHELL, req));
    return;
  }
  if (/^\/api\/(places\/\d+\/photo|inbox\/\d+\/image)$/.test(url.pathname)) {
    event.respondWith(cacheFirst(PHOTOS, req).catch(() => new Response("", { status: 504 })));
  }
});

// The page tells us which files it loaded before this worker took control,
// so the app can open offline from the very first visit.
self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "precache" || !Array.isArray(data.urls)) return;
  const urls = data.urls.filter((u) => typeof u === "string" && (u.startsWith("/assets/") || u.startsWith("/icons/")));
  event.waitUntil(
    caches.open(SHELL).then((cache) =>
      Promise.all(urls.map((u) => cache.match(u).then((hit) => hit || cache.add(u).catch(() => {}))))
    )
  );
});
