// токен входа хранится в localStorage: переключение языка и перезагрузка страницы не требуют повторного ввода PIN (сам токен живёт на сервере ограниченное время)
const ST = { getItem: k => { try { return localStorage.getItem(k) || sessionStorage.getItem(k); } catch { return null; } }, setItem: (k, v) => { try { localStorage.setItem(k, v); } catch { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } } }, removeItem: k => { try { localStorage.removeItem(k); } catch { /* ignore */ } try { sessionStorage.removeItem(k); } catch { /* ignore */ } } };
const $ = s => document.querySelector(s);
const { LANG, LOCALE } = window.I18N;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => n.toLocaleString('ru-RU').replace(/ /g, ' ');
const store = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };

let token = ST.getItem('ds_stoken') || '';
let MENU_CATS = [];
let ME = null, orders = [], timer, LOCS = {}, ITEMS = {}, ADDONS = {}, seen = null, lastRemind = 0, pollN = 0;
let sound = store.get('ds_snd', 'on') !== 'off';

// код этого устройства для режима «персонал входит только с одобренных устройств» (случайный, хранится в браузере)
const DEVICE = (() => { try { let d = localStorage.getItem('st_dev'); if (!/^[a-f0-9]{32}$/.test(d || '')) { d = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('st_dev', d); } return d; } catch { return ''; } })();
const api = (url, opt = {}) => fetch(url, { ...opt, headers: { 'Content-Type': 'application/json', 'x-staff-token': token, 'x-staff-device': DEVICE } });

// ---------- звук ----------
function setSndLabels() {
  $('#snd').classList.toggle('off', !sound); $('#snd').innerHTML = t(sound ? 'st.sound' : 'st.mute');
}
function notifyNew(list) {
  if (sound) DSSound.play('new');
}
// напоминание: заказ ждёт больше 45 секунд, сигнал каждые 30 секунд
setInterval(() => {
  const stale = orders.some(o => o.status === 'new' && Date.now() - o.createdAt > 45000);
  if (stale && sound && Date.now() - lastRemind > 30000) { DSSound.play('reminder'); lastRemind = Date.now(); }
  $('#audioBanner').hidden = !(sound && !$('#app').hidden && !DSSound.running());
}, 2000);
$('#snd').onclick = () => { sound = !sound; store.set('ds_snd', sound ? 'on' : 'off'); setSndLabels(); if (sound) DSSound.play('ok'); };
$('#audioBanner').onclick = async () => { await DSSound.unlock(); DSSound.play('ok'); };

// ---------- данные ----------
async function poll() {
  try {
    const r = await api('/api/staff/orders');
    if (r.status === 401) return logout(true);
    orders = await r.json();
    setLive(true);
    const fresh = orders.filter(o => o.status === 'new' && seen && !seen.has(o.token));
    seen = new Set(orders.map(o => o.token));
    if (fresh.length) notifyNew(fresh);
    render();
    if (pollN++ % 4 === 0) refreshMe();
  } catch { setLive(false); }
}
async function refreshMe() {
  try { const r = await api('/api/staff/me'); if (r.ok) { ME = await r.json(); renderMe(); } } catch { /* ignore */ }
}
function setLive(ok) { const l = $('#live'); l.textContent = t(ok ? 'st.online' : 'st.offline'); l.classList.toggle('err', !ok); }
function renderMe() {
  $('#teamBtn').hidden = !ME || ME.role !== 'manager';
  if (!ME) return;
  $('#meName').textContent = ME.name;
  $('#meRole').textContent = t('st.role.' + ME.role);
  const place = ME.locationId === 'all' ? t('sf.allloc') : (LOCS[ME.locationId] ? tr(LOCS[ME.locationId], 'address') : '');
  const since = new Date(ME.startedAt).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' });
  $('#meSub').textContent = place + ' · ' + tp('st.shiftsince', { t: since }) + ' · ' + tp('st.handled', { n: ME.handled });
}

function ago(ts) {
  const m = Math.floor((Date.now() - ts) / 60000);
  return { text: m < 1 ? t('st.now') : t('st.min', { n: m }), late: m >= 8 };
}
const itemName = i => (ITEMS[i.id] ? tr(ITEMS[i.id], 'name') : i.name);
const addonNames = i => (i.addonIds && i.addonIds.length ? i.addonIds.map(id => (ADDONS[id] ? tr(ADDONS[id], 'name') : id)) : i.addons);
const locName = o => (LOCS[o.locationId] ? tr(LOCS[o.locationId], 'address') : o.location);

function card(o) {
  const a = ago(o.createdAt);
  const items = o.items.map(i => { const ad = addonNames(i); return `<div class="li">${i.qty} × ${esc(itemName(i))} ${esc(I18N.num(i.variant))}${ad.length ? `<small>+ ${ad.map(esc).join(', ')}</small>` : ''}</div>`; }).join('');
  const by = (o.acceptedBy || o.readyBy) ? `<div class="by">${o.acceptedBy ? `<span>${ic('user')} ${tp('st.acceptedby', { name: esc(o.acceptedBy) })}</span>` : ''}${o.readyBy ? `<span>${ic('check')} ${tp('st.readyby', { name: esc(o.readyBy) })}</span>` : ''}</div>` : '';
  const showLoc = (ME && ME.locationId === 'all') ? `<br>${esc(locName(o))}` : '';
  return `<div class="ord ${o.status}">
    <div class="ord-top"><b>№${o.number}</b><span class="age ${a.late && o.status !== 'ready' ? 'late' : ''}">${a.text}</span></div>
    <div class="who">${o.member ? `<span class="club">${t('st.club')}</span> ` : ''}${esc(o.name)} · <a href="tel:${esc(o.phone)}">${esc(o.phone)}</a>${showLoc}</div>
    ${items}
    ${o.bonusUsed ? `<div class="pay bonus">${t('st.bonuspaid', { n: money(o.bonusUsed) })}</div>` : ''}
    ${o.comment ? `<div class="cm">${ic('message-circle')} ${esc(o.comment)}</div>` : ''}
    ${o.paid ? `<div class="pay ok">${t('st.paidonline')}</div>` : `<div class="pay due">${t('st.takecash', { n: money(o.payable) })}</div>`}
    ${by}
    <div class="acts"><button class="${o.status === 'preparing' ? 'ok' : ''}" data-t="${o.token}" data-s="${{ new: 'preparing', preparing: 'ready', ready: 'done' }[o.status]}">${tp('st.act.' + o.status)}</button>
    <button class="sec" data-t="${o.token}" data-s="cancelled" title="${esc(tp('st.cancel'))}" aria-label="${esc(tp('st.cancel'))}">${ic('x')}</button></div></div>`;
}

function render() {
  const filter = $('#loc').hidden ? '' : $('#loc').value;
  const list = orders.filter(o => !filter || filter === 'all' || o.locationId === filter).sort((a, b) => a.createdAt - b.createdAt);
  ['new', 'preparing', 'ready'].forEach(s => {
    const col = list.filter(o => o.status === s);
    $('#c-' + s).textContent = col.length;
    $('#col-' + s).innerHTML = col.map(card).join('') || `<div class="empty">${t('st.empty')}</div>`;
  });
}

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-t]');
  if (!b) return;
  if (b.dataset.s === 'cancelled' && !(await ask(tp('st.confirmcancel'), { ok: tp('dlg.cancelOrder'), cancel: tp('dlg.keep'), danger: true }))) return;
  b.disabled = true;
  const r = await api('/api/staff/orders/' + b.dataset.t, { method: 'PATCH', body: JSON.stringify({ status: b.dataset.s }) });
  if (r.status === 401) return logout(true);
  poll();
});
$('#loc').onchange = render;

// ---------- вход и смена ----------
function showLogin(msg) { $('#app').hidden = true; $('#login').hidden = false; $('#loginErr').textContent = msg || ''; $('#pin').value = ''; }
async function logout(expired) {
  clearInterval(timer);
  if (!expired && token) { try { await api('/api/staff/logout', { method: 'POST' }); } catch { /* ignore */ } }
  token = ''; ME = null; seen = null; ST.removeItem('ds_stoken');
  showLogin(expired ? tp('st.sessionend') : '');
}
$('#out').onclick = () => logout(false);

async function loadRefs() {
  const [locs, menu] = await Promise.all([fetch('/api/locations').then(r => r.json()), fetch('/api/menu').then(r => r.json())]);
  locs.forEach(l => LOCS[l.id] = l);
  MENU_CATS = menu.categories;
  menu.categories.forEach(c => c.items.forEach(i => ITEMS[i.id] = i));
  menu.addons.forEach(a => ADDONS[a.id] = a);
  return locs;
}
async function enter() {
  const locs = await loadRefs();
  await refreshMe();
  if (!ME) return logout(true);
  // продавец шоурума ошибся экраном: переносим вход на его страницу
  if (ME.role === 'seller') { try { localStorage.setItem('ds_seltoken', token); localStorage.removeItem('ds_stoken'); } catch { /* ignore */ } location.replace('/seller.html'); return; }
  if (ME.role === 'manager') {
    $('#loc').innerHTML = `<option value="all">${t('st.all')}</option>` + locs.map(l => `<option value="${l.id}">${esc(tr(l, 'address'))}</option>`).join('');
    $('#loc').value = ME.locationId === 'all' ? 'all' : ME.locationId;
    $('#loc').hidden = false;
  } else $('#loc').hidden = true;
  setSndLabels(); setLive(true);
  $('#login').hidden = true; $('#app').hidden = false;
  await poll(); timer = setInterval(poll, 4000);
}

$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  DSSound.unlock();
  const pin = $('#pin').value.trim(), locationId = $('#loginLoc').value;
  if (!locationId) { $('#loginErr').textContent = tp('st.chooseloc'); return; }
  const r = await fetch('/api/staff/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-staff-device': DEVICE }, body: JSON.stringify({ pin, locationId }) });
  if (r.ok) { const d = await r.json(); token = d.token; ST.setItem('ds_stoken', token); DSSound.play('ok'); enter(); }
  else {
    const j = await r.json().catch(() => ({}));
    $('#loginErr').textContent = j.code === 'device' ? tp('dv.blocked', { c: j.device || '—' }) : r.status === 429 ? tp('st.toomany') : r.status === 400 ? tp('st.chooseloc') : tp('st.badpin');
    $('#pin').value = '';
  }
};

(async function init() {
  const locs = await fetch('/api/locations').then(r => r.json());
  $('#loginLoc').innerHTML = `<option value="">${tp('st.chooseloc')}</option>` + locs.map(l => `<option value="${l.id}">${esc(tr(l, 'address'))}</option>`).join('') + `<option value="all">${tp('st.manager.all')}</option>`;
  if (locs.length === 1) $('#loginLoc').value = locs[0].id; // одна кофейня: выбирать нечего
  setSndLabels();
  if (token) enter();
})();

// ---------- стоп-лист: вкладка «Меню» (чего нет для гостей) и «Расходники» (что заканчивается: зерно, стаканы, ложки…) ----------
let stopTab = 'menu', supAdding = false;
const stopLoc = () => ME.locationId !== 'all' ? ME.locationId : ($('#loc').value && $('#loc').value !== 'all' ? $('#loc').value : '');
async function openStop() {
  const loc = stopLoc();
  $('#stopDlg').hidden = false;
  document.querySelectorAll('#stopTabs [data-st]').forEach(b => b.classList.toggle('on', b.dataset.st === stopTab));
  if (!loc) { $('#stopHint').textContent = tp('st.stop.pick'); $('#stopList').innerHTML = ''; return; }
  const where = ' — ' + (LOCS[loc] ? tr(LOCS[loc], 'address') : loc);
  if (stopTab === 'sup') return renderSupplies(loc, where);
  $('#stopHint').textContent = tp('st.stop.hint') + where;
  const r = await api('/api/staff/stoplist');
  const stop = new Set(((await r.json()).stop || {})[loc] || []);
  $('#stopList').innerHTML = MENU_CATS.flatMap(c => c.items).filter(i => i.variants.some(v => typeof v.price === 'number')).map(i =>
    `<div class="stoprow ${stop.has(i.id) ? 'off' : ''}"><span>${esc(tr(i, 'name'))}</span><button type="button" data-id="${i.id}" data-stopped="${stop.has(i.id) ? 0 : 1}">${stop.has(i.id) ? tp('menu.sold') : '✓'}</button></div>`).join('');
  $('#stopList').onclick = async e => {
    const b = e.target.closest('button[data-id]'); if (!b) return;
    await api('/api/staff/stoplist', { method: 'POST', body: JSON.stringify({ itemId: b.dataset.id, stopped: b.dataset.stopped === '1', locationId: loc }) });
    openStop();
  };
}
async function renderSupplies(loc, where) {
  $('#stopHint').textContent = tp('su.hint') + where;
  const r = await api('/api/staff/supplies?loc=' + encodeURIComponent(loc));
  const items = (await r.json()).items || [];
  const lv = (i, l) => `<button type="button" class="lv lv-${l} ${i.level === l ? 'on' : ''}" data-sup="${i.id}" data-level="${l}">${tp('su.' + l)}</button>`;
  $('#stopList').innerHTML = items.map(i => `<div class="suprow lvl-${i.level}">
      <div class="supname"><b>${esc(i.name)}</b>${i.updatedAt && i.level !== 'ok' ? `<small>${esc(i.updatedBy)} · ${new Date(i.updatedAt).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' })}</small>` : ''}</div>
      <label class="supqty"><input type="number" min="0" step="any" inputmode="decimal" data-qty="${i.id}" value="${i.qty ?? ''}" placeholder="${esc(tp('su.qty'))}" aria-label="${esc(tp('su.qty'))}"><span>${esc(i.unit)}</span></label>
      <div class="lvs">${lv(i, 'ok')}${lv(i, 'low')}${lv(i, 'out')}</div>
    </div>`).join('') + (supAdding
    ? `<form class="supadd" id="supAdd"><input name="name" maxlength="60" placeholder="${esc(tp('su.name'))}" required><input name="unit" maxlength="12" placeholder="${esc(tp('su.unit'))}"><button type="submit">${tp('su.save')}</button></form><p class="superr" id="supErr"></p>`
    : `<button type="button" class="addbtn" id="supAddBtn">${ic('plus')} ${tp('su.add')}</button>`);
  const items0 = new Map(items.map(i => [i.id, i]));
  const save = async (id, level, qty) => {
    await api('/api/staff/supplies/' + id, { method: 'POST', body: JSON.stringify({ level, qty, locationId: loc }) });
    renderSupplies(loc, where);
  };
  $('#stopList').onclick = e => {
    const b = e.target.closest('[data-level]');
    if (b) { const i = items0.get(+b.dataset.sup); const q = $(`[data-qty="${i.id}"]`).value; return save(i.id, b.dataset.level, q === '' ? null : +q); }
    if (e.target.closest('#supAddBtn')) { supAdding = true; renderSupplies(loc, where).then(() => $('#supAdd input').focus()); }
  };
  $('#stopList').onchange = e => {
    const q = e.target.closest('[data-qty]'); if (!q) return;
    const i = items0.get(+q.dataset.qty); save(i.id, i.level, q.value === '' ? null : +q.value);
  };
  const f = $('#supAdd');
  if (f) f.onsubmit = async e => {
    e.preventDefault();
    const res = await api('/api/staff/supplies', { method: 'POST', body: JSON.stringify({ name: f.name.value, unit: f.unit.value }) });
    if (!res.ok) { $('#supErr').textContent = (await res.json()).error || 'Error'; return; }
    supAdding = false; renderSupplies(loc, where);
  };
}
$('#stopTabs').onclick = e => { const b = e.target.closest('[data-st]'); if (b) { stopTab = b.dataset.st; supAdding = false; openStop(); } };
$('#stopBtn').onclick = openStop;
const closeStop = () => { $('#stopDlg').hidden = true; supAdding = false; };
$('#stopClose').onclick = $('#stopX').onclick = closeStop;
$('#stopDlg').onclick = e => { if (e.target.id === 'stopDlg') closeStop(); };
addEventListener('keydown', e => { if (e.key === 'Escape') closeStop(); });

// ---------- клуб на кассе: QR с телефона гостя (сканер вводит его как клавиатура, с Enter) или номер ----------
let CT = null, ctMsg = '';
const ctNum = n => Number(n).toLocaleString('ru-RU').replace(/ /g, ' ');
function openClubTill() {
  CT = null; ctMsg = '';
  $('#clubDlg').hidden = false; $('#clubOut').innerHTML = ''; $('#clubCode').value = '';
  setTimeout(() => $('#clubCode').focus(), 50);
}
function renderClubTill() {
  if (!CT) { $('#clubOut').innerHTML = ''; return; }
  const c = CT;
  $('#clubOut').innerHTML = `${ctMsg ? `<div class="ctok">${esc(ctMsg)}</div>` : ''}
    <div class="ctcard"><div class="nm">${esc(c.name || tp('cl.guestname'))}<span class="ctby ${c.byQr ? 'qr' : 'ph'}">${tp(c.byQr ? 'ct.byqr' : 'ct.byphone')}</span></div>
      <div class="ph">${esc(c.phone)}${c.cardAt ? ' · ' + tp('sa.club.since', { d: new Date(c.cardAt).toLocaleDateString() }) : ''}</div><div class="bal">${ctNum(c.bonus)} <small>${tp('cl.bonuses')}</small></div></div>
    <label class="ctsum">${tp('ct.check')}<input id="ctCheck" type="number" inputmode="numeric" min="1" placeholder="0 ₸"></label>
    <div class="ctacts"><button type="button" class="main" id="ctEarn">${tp('ct.earn')}</button><button type="button" id="ctSpend" ${c.byQr && c.bonus > 0 ? '' : 'disabled'}>${tp('ct.spend')}</button></div>
    <p class="ctnote">${tp(c.byQr ? 'ct.note.qr' : 'ct.note.phone')}</p>
    ${c.byQr ? (c.verified ? `<p class="ctver ok">${tp('cv.ok')}</p>` : `<div class="ctver"><p>${tp('cv.hint')}</p><button type="button" id="ctVerify">${tp('cv.btn')}</button></div>`) : ''}
    ${ME.role === 'manager' && c.byQr === false && c.hasCard ? `<button type="button" class="ctreset" id="ctReset">${tp('ct.reset')}</button>` : ''}`;
  const sum = () => Math.round(+$('#ctCheck').value || 0);
  $('#ctEarn').onclick = () => clubAct('earn', { check: sum() });
  $('#ctSpend').onclick = async () => {
    const check = sum(); if (!check) return say(tp('ct.needcheck'));
    const max = Math.min(c.bonus, Math.floor(check * 0.5)); // не больше половины чека, как в правилах клуба
    if (!(await ask(tp('ct.spendq', { n: ctNum(max), pay: ctNum(check - max) }), { ok: tp('ct.spend') }))) return;
    clubAct('spend', { check, amount: max });
  };
  const vf = $('#ctVerify'); if (vf) vf.onclick = async () => {
    if (!(await ask(tp('cv.q', { name: c.name || tp('cl.guestname'), phone: c.phone }), { ok: tp('cv.btn') }))) return;
    clubAct('verify', {});
  };
  const rs = $('#ctReset'); if (rs) rs.onclick = async () => {
    if (!(await ask(tp('ct.resetq'), { ok: tp('ct.reset'), danger: true }))) return;
    await clubAct('reset', {});
  };
}
async function clubAct(kind, extra) {
  if ((kind === 'earn' || kind === 'spend') && !extra.check) return say(tp('ct.needcheck'));
  const r = await api('/api/staff/club/' + kind, { method: 'POST', body: JSON.stringify({ code: CT.ref, ...extra }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) return say(d.error || 'Error');
  if (kind === 'reset') { CT = null; ctMsg = ''; $('#clubOut').innerHTML = `<div class="ctok">${esc(tp('ct.resetok'))}</div>`; return; }
  ctMsg = kind === 'verify' ? tp('cv.done') : kind === 'earn' ? tp('ct.earned', { n: ctNum(d.added) }) : tp('ct.spent', { n: ctNum(d.spent), pay: ctNum(d.toPay) });
  CT = d; renderClubTill();
}
$('#clubFind').onsubmit = async e => {
  e.preventDefault();
  const code = $('#clubCode').value.trim(); if (!code) return;
  const r = await api('/api/staff/club/lookup', { method: 'POST', body: JSON.stringify({ code }) });
  const d = await r.json().catch(() => ({}));
  $('#clubCode').value = '';
  if (!r.ok) { CT = null; $('#clubOut').innerHTML = `<p class="superr">${esc(d.error || 'Error')}</p>`; $('#clubCode').focus(); return; }
  CT = d; ctMsg = ''; renderClubTill();
  setTimeout(() => { const s = $('#ctCheck'); if (s) s.focus(); }, 30);
};
$('#clubTill').onclick = openClubTill;
$('#clubX').onclick = () => { $('#clubDlg').hidden = true; };
$('#clubDlg').onclick = e => { if (e.target.id === 'clubDlg') $('#clubDlg').hidden = true; };

// ---------- команда и PIN (только менеджер) ----------
let askFor = null;
async function openTeam() {
  $('#teamDlg').hidden = false;
  const r = await api('/api/staff/team');
  if (!r.ok) { $('#teamDlg').hidden = true; return; }
  const list = await r.json();
  $('#teamList').innerHTML = list.filter(m => m.active).map(m => `<div class="trow" data-id="${m.id}"><div>${esc(m.name)}<small>${m.role === 'manager' ? tp('sf.manager') : tp('sf.barista')}${m.locationId && LOCS[m.locationId] ? ' · ' + esc(tr(LOCS[m.locationId], 'address')) : ''}</small></div><button class="end" type="button" data-show="${m.id}">${tp('st.team.show')}</button></div>`).join('');
}
$('#teamList').onclick = e => {
  const b = e.target.closest('[data-show]'); if (!b) return;
  askFor = b.dataset.show; $('#askErr').textContent = ''; $('#askPin').value = ''; $('#askDlg').hidden = false; $('#askPin').focus();
};
$('#askForm').onsubmit = async e => {
  e.preventDefault();
  const r = await api('/api/staff/team/' + askFor + '/pin', { method: 'POST', body: JSON.stringify({ pin: $('#askPin').value }) });
  if (!r.ok) { $('#askErr').textContent = r.status === 429 ? (await r.json()).error : tp('st.ask.bad'); $('#askPin').value = ''; return; }
  const d = await r.json();
  $('#askDlg').hidden = true; $('#askPin').value = '';
  const row = document.querySelector('#teamList .trow[data-id="' + askFor + '"]');
  const btn = row.querySelector('button');
  btn.outerHTML = d.pin ? `<span class="pv">${esc(d.pin)}</span>` : `<small>${esc(tp('st.team.nopin'))}</small>`;
  if (d.pin) setTimeout(() => { const pv = row.querySelector('.pv'); if (pv) pv.outerHTML = `<button class="end" type="button" data-show="${askFor}">${tp('st.team.show')}</button>`; }, 15000);
};
$('#teamBtn').onclick = openTeam;
$('#teamX').onclick = () => { $('#teamDlg').hidden = true; $('#askDlg').hidden = true; };
$('#askX').onclick = () => { $('#askDlg').hidden = true; };
