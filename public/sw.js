// AIZABIZ PWA Service Worker (Transparent Pass-Through & Cache Purger v4)
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', () => {
  // Always let the browser handle network requests directly so stale assets can never cause a black screen
  return;
});
