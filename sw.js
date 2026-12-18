// Keeps RefME Reader working with no internet: the app's own files are stored on the iPad.
// (The papers themselves are in IndexedDB, not here.) Change VERSION to publish an update.
const VERSION = "rr-1.0.1";  // 1.0.1: each PDF stored as its own copy (Safari slice bug)
const CORE = [
  "./", "index.html", "app.css", "manifest.webmanifest",
  "js/app.js", "js/db.js", "js/zip.js", "js/annots.js", "js/viewer.js",
  "vendor/pdf-lib/pdf-lib.min.js", "vendor/pdfjs/pdf.min.mjs", "vendor/pdfjs/pdf.worker.min.mjs",
  "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png",
];

self.addEventListener("install", e => {
  // cache: "reload" so an update gets the new files, not copies the browser kept from before
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(CORE.map(u => new Request(u, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// app files: from the cache (fast, offline); anything else of ours (e.g. font and character maps
// pdf.js asks for): from the network, kept for next time
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(caches.open(VERSION).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const r = await fetch(e.request);
      if (r.ok) c.put(e.request, r.clone());
      return r;
    } catch (err) {
      return (await c.match("index.html")) || Response.error();
    }
  }));
});
