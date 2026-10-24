// Кабинет руководителя на главном экране телефона (PWA): подсказка «Добавить на экран» и кнопка установки.
// Без магазинов приложений: руководитель открывает admin.html и добавляет его на рабочий стол.
(function () {
  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* приватный режим */ } }
  };
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /android/i.test(navigator.userAgent);
  const touch = ios || android || navigator.maxTouchPoints > 1;
  let deferred = null;

  addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; document.dispatchEvent(new Event('adm:installable')); });
  addEventListener('appinstalled', () => { deferred = null; document.dispatchEvent(new Event('adm:installed')); });
  // service worker нужен браузеру для установки; страницы кабинета он всегда берёт из сети и ничего из них не кэширует
  if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));

  async function install() {
    if (!deferred) return false;
    deferred.prompt();
    const r = await deferred.userChoice.catch(() => null);
    deferred = null;
    return !!r && r.outcome === 'accepted';
  }
  // 'installed' — уже на экране; 'prompt' — браузер сам предложит; 'ios' / 'android' — вручную через меню; 'desktop' — на компьютере
  const mode = () => standalone() ? 'installed' : deferred ? 'prompt' : ios ? 'ios' : android ? 'android' : 'desktop';
  const bannerDismissed = () => ls.get('adm_install_hide') === '1';
  const dismissBanner = () => ls.set('adm_install_hide', '1');

  window.ADMIN_APP = { mode, install, touch, bannerDismissed, dismissBanner, standalone };
})();
