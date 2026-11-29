// عند كل نشر جديد: غيّر رقم VERSION ليتجدد الكاش (والـ shell يتحدّث تلقائيًا أيضًا بنمط stale-while-revalidate)
const VERSION = 'v14';
const APP_SHELL_CACHE = `moshafi-shell-${VERSION}`;
const RUNTIME_CACHE = `moshafi-runtime-${VERSION}`;
const AUDIO_CACHE = 'moshafi-audio-v1'; // يديره التطبيق (التنزيلات) ولا يُحذف هنا
const RUNTIME_MAX_ENTRIES = 200;

const SHELL_ASSETS = [
  './', './index.html', './manifest.json',
  './main.css', './mushaf.css', './player.css', './responsive.css',
  './app.js', './mushaf.js', './audio.js', './word-sync.js', './tafsir.js',
  './search.js', './storage.js', './config.js', './data.js', './quran-api.js', './progress.js', './analytics.js',
  './icon-192.png', './icon-512.png',
  './icon-maskable-192.png', './icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(APP_SHELL_CACHE).then((cache) =>
    Promise.all(SHELL_ASSETS.map(async (u) => {
      const res = await fetch(new Request(u, { cache: 'reload' }));
      if (!res.ok) throw new Error(`precache failed: ${u} (${res.status})`);
      await cache.put(u, await cleanResponse(res));
    }))
  ));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => ![APP_SHELL_CACHE, RUNTIME_CACHE, AUDIO_CACHE].includes(k)).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// سفاري/كروم يرفضان تسليم رد فيه تحويل (redirected) لطلب تنقل: «Response served by service worker has redirections».
// نعيد بناء الرد كنسخة نظيفة بنفس المحتوى.
async function cleanResponse(res) {
  if (!res || !res.redirected) return res;
  const body = await res.blob();
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

async function trimCache(cache, max) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

async function staleWhileRevalidate(request, cacheName, { trim = 0 } = {}) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((res) => {
      if (res && res.ok) {
        cache.put(request, res.clone()).then(() => trim && trimCache(cache, trim));
      }
      return res;
    })
    .catch(() => cached);
  return cached || network;
}

// ملفات التطبيق: من الكاش فورًا (يفتح التطبيق بسرعة حتى مع شبكة ضعيفة) مع تحديث الكاش في الخلفية
// فتظهر النسخة الجديدة في الفتحة التالية. لو الملف غير موجود في الكاش نجلبه من الشبكة.
async function cacheFirstRevalidate(event, request, cacheName, { fallbackKey = null } = {}) {
  const cache = await caches.open(cacheName);
  let cached = await cache.match(request, { ignoreSearch: true });
  if (!cached && fallbackKey) cached = await cache.match(fallbackKey);
  const update = fetch(request, { cache: 'no-cache' })
    .then(async (res) => {
      if (res && res.ok) await cache.put(request, await cleanResponse(res.clone()));
      return res;
    })
    .catch(() => null);
  event.waitUntil(update); // يبقي الـ worker حيًّا حتى يكتمل تحديث الكاش
  if (cached) return cleanResponse(cached); // يشمل النسخ القديمة المحفوظة قبل هذا الإصلاح
  return (await update) || Response.error();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (url.origin === location.origin) {
    // التنقل بدون إنترنت يرجع إلى index.html
    if (request.mode === 'navigate') {
      event.respondWith(cacheFirstRevalidate(event, request, APP_SHELL_CACHE, { fallbackKey: './index.html' }));
      return;
    }
    event.respondWith(cacheFirstRevalidate(event, request, APP_SHELL_CACHE));
    return;
  }

  if (url.hostname.includes('fonts.googleapis.com') || url.hostname.includes('fonts.gstatic.com') || url.hostname.includes('api.quran.com')) {
    event.respondWith(staleWhileRevalidate(request, RUNTIME_CACHE, { trim: RUNTIME_MAX_ENTRIES }));
  }
});
