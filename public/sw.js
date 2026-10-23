// Service worker Alpha: сайт открывается без сети, меню берётся из последней копии, показывает push.
// Страницы и скрипты берутся из сети (свежая версия сразу после выкладки), копия нужна только при обрыве связи.
const CACHE = 'ds-v3';
const SHELL = ['/', '/track.html', '/offline.html', '/shop.css', '/config.js', '/pwa.js', '/index-nav.js', '/icons.js', '/i18n.js',
  '/app.js', '/qr.js', '/dialog.js', '/track.js', '/shop.html', '/shop.js', '/shop-order.html', '/shop-order.js', '/sound.js', '/favicon.svg', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/badge-96.png'];
// гостевые данные: при обрыве связи показываем последнюю копию
const DATA = ['/api/menu', '/api/locations', '/api/config', '/api/reviews', '/api/shop/catalog'];
// служебные страницы персонала и владельца, оплата: всегда только из сети, без копий
const BYPASS = /^\/(staff|admin|pay-mock)/;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

async function networkFirst(req, fallbackUrl) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    // ?t=… у страницы заказа и ?lang=… не важны для копии: ищем без параметров
    const hit = await cache.match(req) || await cache.match(req, { ignoreSearch: true }) || (fallbackUrl && await cache.match(fallbackUrl));
    if (hit) return hit;
    throw new Error('offline');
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

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || BYPASS.test(url.pathname)) return;
  if (url.pathname.startsWith('/api/')) {
    if (DATA.includes(url.pathname)) e.respondWith(networkFirst(req));
    return; // заказы, клуб и статус: только живые данные
  }
  if (req.mode === 'navigate') { e.respondWith(networkFirst(req, '/offline.html')); return; }
  if (/^\/(img|audio|icons)\//.test(url.pathname)) { e.respondWith(cacheFirst(req)); return; }
  e.respondWith(networkFirst(req));
});

// --- push ---
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Alpha', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Alpha', {
    body: d.body || '', tag: d.tag, renotify: !!d.tag, icon: '/icons/icon-192.png', badge: '/icons/badge-96.png',
    vibrate: [200, 100, 200], data: { url: d.url || '/' }
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const target = new URL((e.notification.data && e.notification.data.url) || '/', location.origin);
  if (target.origin !== location.origin) return;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const same = wins.find(w => w.url === target.href);
    if (same) return same.focus();
    if (wins[0] && 'navigate' in wins[0]) { await wins[0].navigate(target.href).catch(() => {}); return wins[0].focus(); }
    return self.clients.openWindow(target.href);
  })());
});
// браузер сам сменил подписку: сообщаем серверу новую, чтобы push о заказах не потерялись
self.addEventListener('pushsubscriptionchange', e => {
  e.waitUntil((async () => {
    const old = e.oldSubscription;
    const sub = e.newSubscription || (old && old.options && await self.registration.pushManager.subscribe(old.options).catch(() => null));
    if (!sub) return;
    const j = sub.toJSON();
    // replaces: сервер переносит на новую подписку клуб, согласие на акции и подписки на заказы
    await fetch('/api/push/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: j.endpoint, keys: j.keys, replaces: old ? old.endpoint : undefined }) }).catch(() => {});
  })());
});
