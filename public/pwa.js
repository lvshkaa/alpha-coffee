// Приложение Alpha на телефоне (PWA): установка на главный экран, push, адрес API.
// Подключается после config.js и i18n.js. Наружу: window.DS.
(function () {
  const CFG = window.DS_CONFIG || { api: '', app: false };
  const { LANG } = window.I18N;
  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* приватный режим */ } }
  };

  // --- запросы к API: на сайте свой адрес и cookie, в приложении полный адрес и токен клуба ---
  function headers(extra) {
    const h = { 'Content-Type': 'application/json', 'x-lang': LANG, ...extra };
    const tok = CFG.app && ls.get('ds_ctoken');
    if (tok) h.Authorization = 'Bearer ' + tok;
    return h;
  }
  const url = u => (CFG.api || '') + u;
  function api(u, body, method) {
    return fetch(url(u), { method: method || (body ? 'POST' : 'GET'), headers: headers(), body: body ? JSON.stringify(body) : undefined })
      // сервер недоступен (нет сети или он выключен): вместо «Failed to fetch» понятный текст на языке гостя
      .catch(() => { throw new Error(window.t ? window.t('err.network') : 'Network error'); })
      .then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || 'Error'); return d; });
  }

  // --- установка ---
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let deferred = null;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; document.dispatchEvent(new Event('ds:installable')); });
  addEventListener('appinstalled', () => { deferred = null; hideBanner(); });
  // 'prompt': браузер сам покажет окно установки; 'ios': на iPhone только вручную через «Поделиться»
  const installMode = () => (CFG.app || standalone()) ? null : deferred ? 'prompt' : ios ? 'ios' : null;
  async function install() {
    if (!deferred) return false;
    deferred.prompt();
    const r = await deferred.userChoice.catch(() => null);
    deferred = null;
    return r && r.outcome === 'accepted';
  }

  if (!CFG.app && 'serviceWorker' in navigator) {
    addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }

  // --- push ---
  const pushApi = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  // unsupported | ios-install (на iPhone push только в установленном приложении) | denied | default | granted
  function pushState() {
    if (CFG.app) return 'unsupported'; // в приложении из магазина будет нативный push (этап 2)
    if (!pushApi) return ios && !standalone() ? 'ios-install' : 'unsupported';
    return Notification.permission;
  }
  const b64ToBytes = s => { const p = (s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'); return Uint8Array.from(atob(p), c => c.charCodeAt(0)); };
  let keyCache = null;
  async function vapidKey() {
    if (!keyCache) keyCache = (await api('/api/config')).push.key;
    return keyCache;
  }
  async function current() {
    if (!pushApi) return null;
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? reg.pushManager.getSubscription() : null;
  }
  // opts: { order: token, marketing: true|false }. Разрешение спрашивается только по нажатию гостя.
  async function subscribe(opts = {}) {
    if (!pushApi) throw new Error('unsupported');
    if (Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') throw new Error('denied');
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(await vapidKey()) });
    const j = sub.toJSON();
    const d = await api('/api/push/subscribe', { endpoint: j.endpoint, keys: j.keys, lang: LANG, ...opts });
    ls.set('ds_pushm', d.marketing ? '1' : '0');
    return d;
  }
  // разрешение уже есть: тихо привязываем устройство к заказу или к клубу, ничего не спрашивая
  async function quietLink(opts) {
    if (pushState() !== 'granted') return null;
    try { return await subscribe(opts); } catch { return null; }
  }
  async function endpoint() { const s = await current().catch(() => null); return s ? s.endpoint : undefined; }

  // --- плашка «Установить приложение» (главная страница) ---
  let banner = null;
  function hideBanner() { if (banner) { banner.remove(); banner = null; } }
  function showBanner() {
    const mode = installMode();
    if (!mode || banner || !document.body.dataset.installBanner) return;
    const until = +ls.get('ds_inst_later') || 0;
    if (Date.now() < until) return;
    banner = document.createElement('div');
    banner.className = 'inst';
    banner.setAttribute('role', 'dialog');
    banner.innerHTML = `<div class="inst-ic">${ic('smartphone')}</div><div class="inst-tx"><b>${t('pwa.title')}</b><small>${mode === 'ios' ? t('pwa.ios') : t('pwa.text')}</small></div>
      <div class="inst-act">${mode === 'prompt' ? `<button type="button" class="btn sm fill" data-inst>${t('pwa.install')}</button>` : ''}<button type="button" class="linkbtn" data-later>${t('pwa.later')}</button></div>`;
    document.body.appendChild(banner);
    requestAnimationFrame(() => banner && banner.classList.add('on'));
    banner.querySelector('[data-later]').onclick = () => { ls.set('ds_inst_later', String(Date.now() + 14 * 86400e3)); hideBanner(); };
    const b = banner.querySelector('[data-inst]');
    if (b) b.onclick = async () => { if (await install()) hideBanner(); };
  }
  // не сразу: сначала гость смотрит меню
  document.addEventListener('ds:installable', () => setTimeout(showBanner, 8000));
  addEventListener('load', () => { if (ios) setTimeout(showBanner, 15000); });

  window.DS = { cfg: CFG, api, url, headers, standalone, ios, installMode, install, push: { state: pushState, subscribe, quietLink, current, endpoint }, store: ls };
})();
