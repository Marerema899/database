// Tiene in memoria la pagina: si apre anche senza internet, e subito quando la rete è lenta.
const V = "db-v4", FILE = ["./", "index.html", "db.js", "manifest.webmanifest", "icona-180.png", "icona-192.png", "icona-512.png"];
self.addEventListener("install", e => e.waitUntil(caches.open(V).then(c => c.addAll(FILE.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith("db-") && x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;   // i dati non passano di qui
  const nuova = fetch(e.request.url, { cache: "no-cache" }).then(async r => { if (r.ok) await (await caches.open(V)).put(e.request, r.clone()); return r; });
  e.waitUntil(nuova.catch(() => {}));
  e.respondWith((async () => {
    const copia = await caches.match(e.request, { ignoreSearch: true });
    if (!copia) return nuova;
    // Con la rete buona arriva la versione nuova; se non risponde in 2 secondi e mezzo si usa la copia.
    return Promise.race([nuova.then(r => r.ok ? r : copia).catch(() => copia), new Promise(f => setTimeout(() => f(copia), 2500))]);
  })());
});
