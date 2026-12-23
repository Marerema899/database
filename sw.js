// Tiene in memoria la pagina: si apre anche senza internet.
const V = "db-v2", FILE = ["./", "index.html", "db.js", "manifest.webmanifest", "icona.svg"];
self.addEventListener("install", e => e.waitUntil(caches.open(V).then(c => c.addAll(FILE)).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return;           // i dati non passano di qui
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(V).then(x => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
