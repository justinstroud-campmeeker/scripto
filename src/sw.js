// Offline support for the web app. Network first, so a new deploy shows up on the
// next launch; the cached copy is used when the iPad is offline or the network stalls.
// Bump VERSION only to force-drop old caches; normal updates don't need it.

const VERSION = 'v1';
const CACHE = `scripto-${VERSION}`;
const NETWORK_TIMEOUT = 3000;

// Everything the app needs to start. Keep in step with the files under src/.
const SHELL = [
  './',
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-32.png',
  'icons/icon-512-maskable.png',
  'js/app.js',
  'js/dom.js',
  'js/export.js',
  'js/platform-web.js',
  'js/sidebar.js',
  'js/store.js',
  'js/subtitles.js',
  'js/unreal.js',
  'js/views/characters.js',
  'js/views/locations.js',
  'js/views/script.js',
  'js/views/series.js',
  'js/views/unreal.js',
  'js/collab/binding.js',
  'js/collab/online.js',
  'js/collab/presence.js',
  'js/collab/session.js',
  'vendor/yjs.mjs',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('scripto-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function fromNetwork(request) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), NETWORK_TIMEOUT);
    fetch(request).then(
      (response) => {
        clearTimeout(timer);
        resolve(response);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  // The collaboration API is always live, never cached. /s/<id> links redirect to the app.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/s/')) return;

  event.respondWith(
    fromNetwork(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        if (request.mode === 'navigate') return caches.match('index.html');
        return Response.error();
      }),
  );
});
