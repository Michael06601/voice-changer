// Keeps a copy of the app on the device, so that it opens and works without a connection.
const CACHE = 'voice-changer';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  // Built files carry a fingerprint in their name, so a kept copy is never out of date.
  const fixed = request.url.startsWith(`${self.registration.scope}assets/`);
  event.respondWith(fixed ? kept(request).then((found) => found ?? fresh(request)) : fresh(request).catch(() => fallback(request)));
});

const kept = async (request) => (await caches.open(CACHE)).match(request, { ignoreSearch: true, ignoreVary: true });

async function fresh(request) {
  const response = await fetch(request);
  if (response.status === 200) {
    const copy = response.clone();
    // A full disk must not stop the app from loading.
    caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
  }
  return response;
}

const fallback = async (request) => (await kept(request)) ?? Response.error();
