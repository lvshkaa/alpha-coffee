// Экран продавца шоурума: вход по личному PIN, заказы с сайта (со звуком о новых) и продажа в зале.
// Аналитики, склада, цен и сотрудников здесь нет. Вкладки рисует admin-shop.js (window.SHOP_SELLER).
window.SHOP_SELLER = true;
const ST = { get: k => { try { return localStorage.getItem(k) || ''; } catch { return ''; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } }, del: k => { try { localStorage.removeItem(k); } catch { /* ignore */ } } };
const $ = s => document.querySelector(s);
const { LOCALE } = window.I18N;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => Math.round(n).toLocaleString('ru-RU').replace(/ /g, ' ') + ' ₸';
const num = n => n.toLocaleString('ru-RU').replace(/ /g, ' ');
const dt = ts => new Date(ts).toLocaleString(LOCALE, { timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
let token = ST.get('ds_seltoken'), view = 'sorders';
let sound = ST.get('ds_selsnd') !== 'off', known = null;
// admin-shop.js ходит через A(): тот же вызов, но с токеном сотрудника
// код этого устройства для режима «персонал входит только с одобренных устройств» (случайный, хранится в браузере)
const DEVICE = (() => { try { let d = localStorage.getItem('st_dev'); if (!/^[a-f0-9]{32}$/.test(d || '')) { d = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('st_dev', d); } return d; } catch { return ''; } })();
const A = (url, opt = {}) => fetch(url, { ...opt, headers: { 'Content-Type': 'application/json', 'x-staff-token': token, 'x-staff-device': DEVICE } });

function logout() {
  if (token) A('/api/staff/logout', { method: 'POST' }).catch(() => {});
  token = ''; ST.del('ds_seltoken'); known = null;
  $('#app').hidden = true; $('#login').hidden = false; $('#pin').value = '';
}

// ---------- вкладки ----------
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => show(b.dataset.view));
function show(v) {
  view = v;
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  ['sorders', 'ssale'].forEach(x => $('#view-' + x).hidden = x !== v);
  SHOP.load(v);
}

// ---------- звук о новом заказе ----------
function setSnd() { $('#snd').classList.toggle('off', !sound); $('#snd').innerHTML = t(sound ? 'st.sound' : 'st.mute'); }
$('#snd').onclick = () => { sound = !sound; ST.set('ds_selsnd', sound ? 'on' : 'off'); setSnd(); if (sound) DSSound.play('ok'); };
$('#audioBanner').onclick = async () => { await DSSound.unlock(); DSSound.play('ok'); };
setInterval(() => { $('#audioBanner').hidden = !(sound && !$('#app').hidden && !DSSound.running()); }, 2000);
// admin-shop.js сообщает список активных заказов при каждом обновлении
window.onShopOrders = list => {
  const fresh = list.filter(o => o.status === 'new').map(o => o.token);
  if (known && sound && fresh.some(tk => !known.has(tk))) DSSound.play('new');
  known = new Set(fresh);
};
// заказы обновляем и на вкладке продажи: звук о новом заказе не должен пропасть
setInterval(() => { if (!$('#app').hidden && view !== 'sorders') A('/api/staff/shop/orders').then(r => r.ok ? r.json() : null).then(l => { if (l) { window.onShopOrders(l); const n = l.filter(o => o.status === 'new').length; $('#sordersCnt').hidden = !n; $('#sordersCnt').textContent = n; } }).catch(() => {}); }, 15000);

// ---------- вход ----------
async function start() {
  const r = await A('/api/staff/me');
  if (!r.ok) return logout();
  const me = await r.json();
  if (me.role !== 'seller' && me.role !== 'manager') {
    // бариста зашёл не туда: подсказываем его экран
    logout(); $('#badRole').hidden = false; $('#badRole').innerHTML = t('se.barista'); return;
  }
  $('#who').textContent = me.name;
  $('#login').hidden = true; $('#app').hidden = false;
  setSnd(); show(view);
}
$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  $('#badRole').hidden = true;
  const locs = await fetch('/api/locations').then(r => r.json()).catch(() => []);
  const r = await fetch('/api/staff/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-staff-device': DEVICE }, body: JSON.stringify({ pin: $('#pin').value, locationId: locs[0]?.id || '' }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { $('#loginErr').textContent = j.code === 'device' ? tp('dv.blocked', { c: j.device || '—' }) : r.status === 429 ? tp('ad.toomany') : tp('st.badpin'); $('#pin').value = ''; return; }
  token = j.token; ST.set('ds_seltoken', token); start();
};
$('#out').onclick = logout;
if (token) start();
