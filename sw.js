// Service worker: lưu sẵn giao diện để app mở được cả khi mất mạng.
// Khi sửa code, tăng số phiên bản CACHE để máy người dùng nhận bản mới.
const CACHE = 'dtl-v1.2.0';
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './imgproc.js',
  './imgworker.js',
  './mathtex.js',
  './manifest.webmanifest',
  './vendor/docx.umd.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  // Chỉ xử lý file của chính app; lời gọi Gemini API đi thẳng ra mạng.
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  // Mạng trước (để luôn có bản mới), mất mạng thì dùng bản đã lưu.
  e.respondWith(
    fetch(req)
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('./index.html')))
  );
});
