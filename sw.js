/* Service worker de BBV Collection: permite instalar la app y abrirla sin conexión.
 * - La web (index.html, app.js, styles.css, iconos): primero la red, para ver siempre la
 *   última versión; sin conexión, la última guardada.
 * - Portadas (/covers/…): su nombre es el hash del contenido, así que la guardada vale siempre.
 * - /api/state: primero la red; sin conexión, la última copia (solo lectura: los cambios
 *   fallan con «Sin conexión con el servidor»). Lo demás de la API nunca se guarda.
 * Solo funciona con HTTPS (o en localhost). */
const CACHE = 'bbv-v2';
const SHELL = ['/', '/app.js', '/logica.js', '/styles.css', '/manifest.webmanifest', '/logo.png', '/favicon.ico',
  '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function networkFirst(req, key = req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(key, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(key);
    if (!hit) throw err;
    // se avisa a la app de que son datos guardados (ver api() en app.js)
    const headers = new Headers(hit.headers);
    headers.set('X-Biblioteca-Cache', '1');
    return new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers });
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/covers/')) return e.respondWith(cacheFirst(req));
  if (url.pathname === '/api/state') return e.respondWith(networkFirst(req));
  if (url.pathname.startsWith('/api/')) return;
  // cualquier navegación (/, /#/libros…) es index.html
  if (req.mode === 'navigate') return e.respondWith(networkFirst(req, '/'));
  if (SHELL.includes(url.pathname) || /^\/icon-[\w-]+\.png$/.test(url.pathname)) return e.respondWith(networkFirst(req));
});
