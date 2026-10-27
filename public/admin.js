// токен входа хранится в localStorage: переключение языка и перезагрузка страницы не требуют повторного ввода PIN (сам токен живёт на сервере ограниченное время)
const ST = { getItem: k => { try { return localStorage.getItem(k) || sessionStorage.getItem(k); } catch { return null; } }, setItem: (k, v) => { try { localStorage.setItem(k, v); } catch { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } } }, removeItem: k => { try { localStorage.removeItem(k); } catch { /* ignore */ } try { sessionStorage.removeItem(k); } catch { /* ignore */ } } };
const $ = s => document.querySelector(s);
const { LANG, LOCALE } = window.I18N;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => Math.round(n).toLocaleString('ru-RU').replace(/ /g, ' ') + ' ₸';
const num = n => n.toLocaleString('ru-RU').replace(/ /g, ' ');
const dt = ts => new Date(ts).toLocaleString(LOCALE, { timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
let token = ST.getItem('ds_atoken') || '';
let LOCS = {}, ITEMS = {}, view = 'today';
const H = () => ({ 'Content-Type': 'application/json', 'x-admin-token': token });
const A = (url, opt = {}) => fetch(url, { ...opt, headers: H() });
const locName = id => id === 'all' ? t('sf.allloc') : (LOCS[id] ? tr(LOCS[id], 'address') : id);
const itemLabel = i => (ITEMS[i.id] ? tr(ITEMS[i.id], 'name') + (i.variant ? ' ' + I18N.num(i.variant) : '') : i.name);
const stars = n => Array.from({ length: 5 }, (_, i) => ic('star', i < n ? '' : 'ic-off')).join('');

// ---------- вкладки ----------
// два раздела: кофейня (аналитика, сотрудники…) и шоурум (заказы, товары, склад…; admin-shop.js)
const COFFEE_VIEWS = ['stats', 'staff', 'locs', 'sup', 'reviews', 'menu', 'news', 'sys'];
const SHOP_VIEWS = ['sstats', 'sorders', 'sprod', 'sstock', 'ssale', 'simport'];
const lastView = { today: 'today', coffee: 'stats', shop: 'sstats' };
const ALL_VIEWS = ['today', ...COFFEE_VIEWS, ...SHOP_VIEWS];
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => show(b.dataset.view));
$('#sect').onclick = e => { const b = e.target.closest('[data-sect]'); if (b) show(lastView[b.dataset.sect]); };
function show(v) {
  view = v;
  const shop = SHOP_VIEWS.includes(v), today = v === 'today';
  lastView[today ? 'today' : shop ? 'shop' : 'coffee'] = v;
  clearInterval(todayTimer);
  try { sessionStorage.setItem('ad_view', v); } catch { /* ignore */ }
  document.querySelectorAll('#sect [data-sect]').forEach(b => b.classList.toggle('on', b.dataset.sect === (today ? 'today' : shop ? 'shop' : 'coffee')));
  $('#coffeeTabs').hidden = today || shop; $('#shopTabs').hidden = today || !shop;
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  ALL_VIEWS.forEach(x => $('#view-' + x).hidden = x !== v);
  $('#statsCtl').style.display = v === 'stats' ? 'contents' : 'none';
  load();
}
async function load() {
  if (SHOP_VIEWS.includes(view)) return window.SHOP && SHOP.load(view);
  try {
    if (view === 'today') await loadToday();
    else if (view === 'stats') await loadStats();
    else if (view === 'staff') await loadStaff();
    else if (view === 'locs') await loadPlaces();
    else if (view === 'sup') await loadSup();
    else if (view === 'reviews') await loadReviews();
    else if (view === 'menu') await loadMenu();
    else if (view === 'news') await loadNews();
    else await loadSys();
  } catch (e) { /* нет связи */ }
}

// ---------- расходники: остатки по точке, приход и пересчёт, порог «мало», нормы расхода на напиток ----------
// Остаток уменьшается сам, когда бариста отмечает напиток «Готов» (по нормам ниже). Приход прибавляет, пересчёт ставит точное число.
let supLoc = '', supEdit = null; // точка и открытая для правки норма ('itemId|variant')
const qn = x => (x === null || x === undefined ? '—' : num(Math.round(x * 100) / 100));
async function loadSup() {
  const el = $('#view-sup');
  const locs = Object.values(LOCS).filter(l => (l.status || 'open') !== 'soon');
  if (!locs.some(l => l.id === supLoc)) supLoc = locs[0] ? locs[0].id : '';
  const [stockR, normsR] = await Promise.all([supLoc ? A('/api/admin/supplies/stock?loc=' + encodeURIComponent(supLoc)) : null, A('/api/admin/supplies/norms')]);
  if ((stockR && stockR.status === 401) || normsR.status === 401) return logout();
  const items = stockR && stockR.ok ? await stockR.json() : [], N = await normsR.json();
  const sname = id => { const s = N.supplies.find(x => x.id === id); return s ? s.name : '?'; };
  const sunit = id => { const s = N.supplies.find(x => x.id === id); return s ? s.unit : ''; };
  const iname = i => (ITEMS[i.id] ? tr(ITEMS[i.id], 'name') : i.name);
  const lvlTag = x => x.level === 'ok' ? '' : `<span class="lvl ${x.level}">${t(x.level === 'out' ? 'su.out' : 'su.low')}</span>`;
  const chips = rows => rows.length ? rows.map(r => `${esc(sname(r.supplyId))} ${qn(r.amount)} ${esc(sunit(r.supplyId))}`).join(' · ') : t('sp.n.none');
  const editor = (key, rows) => `<form data-nform="${esc(key)}">${(rows.length ? rows : [{ supplyId: 0, amount: '' }]).map(r => `<div class="er"><select name="s"><option value="0">—</option>${N.supplies.map(s => `<option value="${s.id}" ${s.id === r.supplyId ? 'selected' : ''}>${esc(s.name)} (${esc(s.unit)})</option>`).join('')}</select><input name="a" type="number" min="0" step="0.001" inputmode="decimal" value="${r.amount}" placeholder="0"></div>`).join('')}
      <button type="button" class="btn sec sm" data-nrow>${t('sp.n.addrow')}</button>
      <small class="empty">${t('sp.n.edhint')}</small><p class="err" data-nerr></p>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn sm">${t('sp.n.save')}</button><button type="button" class="btn sec sm" data-ncancel>${t('pl.cancel')}</button></div></form>`;
  const nrow = (key, label, n) => `<div class="nrow"><span>${label ? `<b>${esc(label)}</b>: ` : ''}${chips(n.rows)} <span class="tag ${n.custom ? 'own' : ''}">${t(n.custom ? 'sp.n.own' : 'sp.n.def')}</span></span>
      <span style="display:flex;gap:6px">${supEdit === key ? '' : `<button type="button" class="btn sec sm" data-nedit="${esc(key)}">${t('sp.n.edit')}</button>`}${n.custom ? `<button type="button" class="btn sec sm" data-nreset="${esc(key)}">${t('sp.n.reset')}</button>` : ''}</span></div>
      ${supEdit === key ? editor(key, n.rows) : ''}`;
  el.innerHTML = `<div class="card"><div class="bar" style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center"><h2>${t('sp.title')}</h2>
      ${locs.length > 1 ? `<select id="supLoc">${locs.map(l => `<option value="${l.id}" ${l.id === supLoc ? 'selected' : ''}>${esc(tr(l, 'address'))}</option>`).join('')}</select>` : `<b>${esc(locs[0] ? tr(locs[0], 'address') : '')}</b>`}</div>
      <p class="empty">${t('sp.h')}</p>
      <div class="tw"><table class="t suptbl"><thead><tr><th>${t('sp.c.name')}</th><th>${t('sp.c.left')}</th><th>${t('sp.c.low')}</th><th>${t('sp.c.day')}</th><th>${t('sp.c.days')}</th><th>${t('sp.c.op')}</th></tr></thead><tbody>
      ${items.map(x => `<tr><td><b>${esc(x.name)}</b></td><td>${x.qty === null ? `<small class="empty">${t('sp.noqty')}</small>` : `${qn(x.qty)} ${esc(x.unit)}`}${lvlTag(x)}</td>
        <td><input type="number" min="0" step="any" inputmode="decimal" data-lowat="${x.id}" value="${x.lowAt ?? ''}" placeholder="—" aria-label="${esc(tp('sp.c.low'))}"></td>
        <td>${x.perDay ? `${qn(x.perDay)} ${esc(x.unit)}` : '—'}</td><td>${x.daysLeft === null ? '—' : t('sp.days', { n: x.daysLeft })}</td>
        <td><form data-stock="${x.id}"><select name="op"><option value="in">${t('sp.op.in')}</option><option value="count">${t('sp.op.count')}</option></select><input name="qty" type="number" min="0" step="any" inputmode="decimal" required placeholder="${esc(x.unit)}"><button class="btn sm">OK</button></form></td></tr>`).join('') || `<tr><td colspan="6" class="empty">${t('sp.noloc')}</td></tr>`}
      </tbody></table></div><p class="err" id="supErr"></p>
      <form class="supadd" id="supAdd"><label>${t('sp.add.name')}<input name="name" required maxlength="60" placeholder="${esc(tp('sp.add.ph'))}"></label><label>${t('sp.add.unit')}<input name="unit" required maxlength="12" placeholder="${esc(tp('sp.add.uph'))}" style="width:110px"></label><button class="btn">${t('sp.add.btn')}</button></form></div>
    <div class="card norms" style="margin-top:16px"><h2>${t('sp.n.title')}</h2><p class="empty">${t('sp.n.h')}</p>
      ${N.items.map(i => `<div class="nitem"><div class="nhead"><b>${esc(iname(i))}</b></div>${i.variants.map((v, vi) => nrow(i.id + '|' + vi, v.label || (i.variants.length > 1 ? '#' + (vi + 1) : ''), v)).join('')}</div>`).join('')}
      <div class="nitem"><div class="nhead"><b>${t('sp.n.addons')}</b></div>${N.addons.map(a => a.id === 'altmilk' ? `<div class="nrow"><span><b>${t('sp.n.a.altmilk')}</b>: ${t('sp.n.altmilk')}</span></div>` : nrow('addon:' + a.id + '|-1', tp('sp.n.a.' + a.id), a)).join('')}</div></div>`;
  const err = m => { const e = $('#supErr'); if (e) e.textContent = m; };
  const call = async (url, method, body) => { const r = await A(url, { method, body: JSON.stringify(body) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Error'); return j; };
  if ($('#supLoc')) $('#supLoc').onchange = e => { supLoc = e.target.value; loadSup(); };
  el.onchange = async e => {
    const lw = e.target.closest('[data-lowat]'); if (!lw) return;
    try { await call('/api/admin/supplies/' + lw.dataset.lowat, 'PATCH', { lowAt: lw.value === '' ? null : +lw.value }); lw.style.borderColor = 'var(--green)'; } catch (ex) { err(ex.message); }
  };
  el.onsubmit = async e => {
    e.preventDefault();
    const f = e.target;
    try {
      if (f.dataset.stock) {
        await call('/api/admin/supplies/' + f.dataset.stock + '/stock', 'POST', { locationId: supLoc, op: f.op.value, qty: +f.qty.value });
        say(tp(f.op.value === 'in' ? 'sp.done.in' : 'sp.done.count')); return loadSup();
      }
      if (f.id === 'supAdd') { await call('/api/admin/supplies', 'POST', { name: f.name.value, unit: f.unit.value }); say(tp('sp.added')); return loadSup(); }
      if (f.dataset.nform) {
        const [itemId, v] = f.dataset.nform.split('|');
        const rows = [...f.querySelectorAll('.er')].map(r => ({ supplyId: +r.querySelector('select').value, amount: +r.querySelector('input').value || 0 })).filter(r => r.supplyId && r.amount > 0);
        await call('/api/admin/supplies/norms', 'PUT', { itemId, variant: +v, rows }); supEdit = null; return loadSup();
      }
    } catch (ex) { const ne = f.querySelector('[data-nerr]'); if (ne) ne.textContent = ex.message; else err(ex.message); }
  };
  el.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.nedit) { supEdit = b.dataset.nedit; return loadSup(); }
    if (b.dataset.ncancel !== undefined) { supEdit = null; return loadSup(); }
    if (b.dataset.nrow !== undefined) { const f = b.closest('form'), rows = f.querySelectorAll('.er'), c = rows[rows.length - 1].cloneNode(true); c.querySelector('input').value = ''; c.querySelector('select').value = '0'; rows[rows.length - 1].after(c); return; }
    if (b.dataset.nreset) {
      const [itemId, v] = b.dataset.nreset.split('|');
      try { await call('/api/admin/supplies/norms', 'DELETE', { itemId, variant: +v }); supEdit = null; loadSup(); } catch (ex) { err(ex.message); }
    }
  };
}

// ---------- точки кофейни: добавление новой, правка, открытие ----------
let plEdit = null; // id точки в режиме правки или 'new' для новой
async function refreshLocs() {
  const locs = await fetch('/api/locations').then(r => r.json());
  for (const k of Object.keys(LOCS)) delete LOCS[k];
  locs.forEach(l => LOCS[l.id] = l);
  const sel = $('#loc'), cur = sel.value;
  sel.innerHTML = `<option value="">${tp('ad.allloc')}</option>` + locs.map(l => `<option value="${l.id}">${esc(tr(l, 'address'))}</option>`).join('');
  sel.value = cur;
}
function placeForm(l) {
  const v = k => esc(l && l[k] !== undefined ? l[k] : '');
  const soon = l ? (l.status || 'open') === 'soon' : true;
  return `<form class="plform" data-plform="${l ? l.id : 'new'}">
    <label class="w2">${t('pl.f.address')}<input name="address" required maxlength="80" value="${v('address')}" placeholder="${esc(tp('pl.f.address.ph'))}"></label>
    <label class="w2">${t('pl.f.sub')}<input name="sub" maxlength="80" value="${v('sub')}" placeholder="${esc(tp('pl.f.sub.ph'))}"></label>
    <label>${t('pl.f.address_kk')}<input name="address_kk" maxlength="80" value="${v('address_kk')}"></label>
    <label>${t('pl.f.address_en')}<input name="address_en" maxlength="80" value="${v('address_en')}"></label>
    <label>${t('pl.f.open')}<input name="open" type="time" required value="${v('open') || '08:00'}"></label>
    <label>${t('pl.f.close')}<input name="close" type="time" required value="${v('close') || '22:00'}"></label>
    <label class="w2">${t('pl.f.link')}<input name="link2gis" type="url" inputmode="url" maxlength="300" value="${v('link2gis')}" placeholder="https://go.2gis.com/…"><small>${t('pl.f.link.hint')}</small></label>
    ${l && !soon ? '' : `<div class="w2 radios"><label><input type="radio" name="status" value="soon" ${soon ? 'checked' : ''}> ${t('pl.st.soon')}</label><label><input type="radio" name="status" value="open" ${soon ? '' : 'checked'}> ${t('pl.st.opennow')}</label></div>
    <label class="w2">${t('pl.f.soon')}<input name="soon" maxlength="60" value="${v('soon')}" placeholder="${esc(tp('pl.f.soon.ph'))}"><small>${t('pl.f.soon.hint')}</small></label>`}
    <p class="err w2" data-plerr></p>
    <div class="w2" style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn">${t(l ? 'pl.save' : 'pl.add')}</button><button type="button" class="btn sec" data-plcancel>${t('pl.cancel')}</button></div>
  </form>`;
}
async function loadPlaces() {
  const r = await A('/api/admin/places');
  if (r.status === 401 || r.status === 429) return logout();
  const list = await r.json(), box = $('#view-locs');
  box.innerHTML = `<div class="card"><div class="bar"><h2>${t('pl.title')}</h2>${plEdit === 'new' ? '' : `<button class="btn" type="button" data-pladd>${ic('plus')} ${t('pl.addbtn')}</button>`}</div>
    <p class="empty">${t('pl.hint')}</p>
    ${plEdit === 'new' ? placeForm(null) : ''}
    <div class="plist">${list.map(l => {
      const soon = (l.status || 'open') === 'soon';
      return `<div class="pl ${soon ? 'soon' : ''}"><h3>${esc(l.address)} <span class="plst ${soon ? 'soon' : ''}">${soon ? t('pl.st.soon') + (l.soon ? ' · ' + esc(l.soon) : '') : t('pl.st.open')}</span></h3>
        <div class="meta">${l.sub ? esc(l.sub) + ' · ' : ''}${l.open} – ${l.close} · ${t('pl.orders', { n: l.orders })}<br>
          ${l.link2gis ? `<a href="${esc(l.link2gis)}" target="_blank" rel="noopener">${t('pl.open2gis')} ↗</a>` : t('pl.nolink')}</div>
        ${plEdit === l.id ? placeForm(l) : `<div class="acts">${soon ? `<button class="btn" type="button" data-plopen="${l.id}">${t('pl.openbtn')}</button>` : ''}<button class="btn sec" type="button" data-pledit="${l.id}">${t('pl.edit')}</button>${soon && !l.base && !l.orders ? `<button class="btn sec" type="button" data-pldel="${l.id}">${t('pl.del')}</button>` : ''}</div>`}
      </div>`;
    }).join('')}</div></div>`;
  const send = async (url, method, body) => { const res = await A(url, { method, body: JSON.stringify(body) }); const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error || 'Error'); return j; };
  box.onclick = async e => {
    const b = e.target.closest('[data-pladd],[data-pledit],[data-plcancel],[data-plopen],[data-pldel]'); if (!b) return;
    if (b.dataset.pladd !== undefined) { plEdit = 'new'; return loadPlaces(); }
    if (b.dataset.pledit) { plEdit = b.dataset.pledit; return loadPlaces(); }
    if (b.dataset.plcancel !== undefined) { plEdit = null; return loadPlaces(); }
    const l = list.find(x => x.id === (b.dataset.plopen || b.dataset.pldel));
    try {
      if (b.dataset.plopen) {
        if (!(await ask(tp('pl.openq', { a: l.address }), { ok: tp('pl.openbtn') }))) return;
        await send('/api/admin/places/' + l.id, 'PATCH', { status: 'open' }); await say(tp('pl.opened'));
      } else {
        if (!(await ask(tp('pl.delq', { a: l.address }), { ok: tp('pl.del'), danger: true }))) return;
        await send('/api/admin/places/' + l.id, 'DELETE', {});
      }
      await refreshLocs(); loadPlaces();
    } catch (ex) { say(ex.message); }
  };
  box.onsubmit = async e => {
    const f = e.target.closest('[data-plform]'); if (!f) return;
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(f).entries()), id = f.dataset.plform;
    try {
      if (id === 'new') { await send('/api/admin/places', 'POST', fd); plEdit = null; await refreshLocs(); await loadPlaces(); say(tp('pl.added')); }
      else { await send('/api/admin/places/' + id, 'PATCH', fd); plEdit = null; await refreshLocs(); loadPlaces(); }
    } catch (ex) { f.querySelector('[data-plerr]').textContent = ex.message; }
  };
}

// ---------- «Сегодня»: что происходит прямо сейчас ----------
let todayTimer = null;
const chip = d => d === null || d === undefined ? '' : `<span class="tdchip ${d > 0 ? 'up' : d < 0 ? 'down' : ''}">${d > 0 ? '▲ +' : d < 0 ? '▼ −' : '= '}${Math.abs(d)}%</span>`;
function spark(week) {
  const max = Math.max(1, ...week), w = 150, h = 56, bw = 16, gap = (w - bw * 7) / 6;
  return `<svg class="tdspark" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(tp('td.week'))}">${week.map((v, i) => { const bh = Math.max(3, Math.round(v / max * (h - 4))); return `<rect class="${i === 6 ? 'now' : ''}" x="${Math.round(i * (bw + gap))}" y="${h - bh}" width="${bw}" height="${bh}" rx="3"/>`; }).join('')}</svg>`;
}
function todayHtml(d) {
  const c = d.coffee, s = d.shop, hm = new Date(d.now).toLocaleTimeString(LOCALE, { timeZone: 'Asia/Almaty', hour: '2-digit', minute: '2-digit' });
  const date0 = new Date(d.now).toLocaleDateString(LOCALE, { timeZone: 'Asia/Almaty', weekday: 'long', day: 'numeric', month: 'long' }), date = date0.charAt(0).toUpperCase() + date0.slice(1);
  const pills = (arr) => `<span class="tdpills">${arr.filter(x => x[1] > 0).map(([k, n, hot]) => `<span class="tdpill ${hot ? 'hot' : ''}">${esc(tp(k))}: ${n}</span>`).join('') || `<span class="tdpill">${esc(tp('td.none'))}</span>`}</span>`;
  const att = d.attention.map(a => `<div class="tdit ${a.level}"><div>${t('td.a.' + a.k, { n: a.n, names: esc(a.names.join(', ')), sla: d.sla })}${a.names.length && !/\{names\}/.test(tp('td.a.' + a.k)) ? `<small>${esc(a.names.join(', '))}${a.n > a.names.length ? '…' : ''}</small>` : ''}</div><button type="button" class="btn sec" data-go="${a.go}">${t('td.open')}</button></div>`).join('');
  return `<div class="tdhead"><div><h2>${esc(date)}</h2><small>${t('td.updated', { t: hm })}</small></div><button class="btn sec" type="button" id="tdRefresh">${t('td.refresh')}</button></div>
    <div class="card tdhero"><div><span class="tdlbl">${t('td.total')}</span><span class="tdbig">${fmt(d.total.today)}</span>
      ${chip(d.total.delta)}<span class="tdsub">${t('td.vsyest', { y: fmt(d.total.yesterdaySoFar) })} · ${t('td.yestfull', { y: fmt(d.total.yesterday) })}</span></div>${spark(d.total.week)}</div>
    <div class="grid" style="margin-top:14px">
      <div class="card"><span class="tdlbl">${t('sa.coffee')}</span><span class="tdmid">${fmt(c.today.revenue)}</span>${chip(c.delta.revenue)}
        <div style="margin-top:10px">
          <div class="tdrow"><span>${t('td.orders')}</span><i>${c.today.orders} <small style="color:var(--muted);font-weight:600">${t('td.yestn', { n: c.yesterdaySoFar.orders })}</small></i></div>
          <div class="tdrow"><span>${t('td.avg')}</span><i>${fmt(c.today.avgCheck)}</i></div>
          <div class="tdrow"><span>${t('td.inwork')}</span>${pills([['td.st.new', c.active.new], ['td.st.preparing', c.active.preparing], ['td.st.ready', c.active.ready]])}</div>
          ${c.late ? `<div class="tdrow"><span>${t('td.late', { sla: d.sla })}</span>${pills([['td.orders', c.late, true]])}</div>` : ''}
        </div></div>
      <div class="card"><span class="tdlbl">${t('sa.shop')}</span><span class="tdmid">${fmt(s.today.revenue)}</span>${chip(s.delta.revenue)}
        <div style="margin-top:10px">
          <div class="tdrow"><span>${t('td.orders')}</span><i>${s.today.orders} <small style="color:var(--muted);font-weight:600">${t('td.yestn', { n: s.yesterdaySoFar.orders })}</small></i></div>
          <div class="tdrow"><span>${t('td.channels')}</span><i>${t('td.store', { n: s.store })} · ${t('td.site', { n: s.onlineToday })}</i></div>
          <div class="tdrow"><span>${t('td.avg')}</span><i>${fmt(s.today.avgCheck)}</i></div>
          <div class="tdrow"><span>${t('td.siteorders')}</span>${pills([['td.st.new', s.active.new, s.active.new > 0], ['td.st.packing', s.active.packing], ['td.st.ready', s.active.ready], ['td.st.awaiting', s.active.awaiting]])}</div>
        </div></div></div>
    <div class="card" style="margin-top:14px"><h2>${t('td.att')}</h2>${att ? `<div class="tdatt">${att}</div>` : `<div class="tdok">${t('td.calm')}</div>`}</div>`;
}
async function loadToday() {
  const box = $('#view-today');
  const r = await A('/api/admin/today');
  if (r.status === 401 || r.status === 429) return logout();
  if (!r.ok) { box.innerHTML = `<div class="card"><p class="empty">${t('td.err')}</p></div>`; return; }
  box.innerHTML = todayHtml(await r.json());
  $('#tdRefresh').onclick = () => loadToday();
  box.querySelectorAll('[data-go]').forEach(b => b.onclick = () => show(b.dataset.go));
  // экран остаётся живым: цифры обновляются раз в минуту, пока он открыт и вкладка видна
  clearInterval(todayTimer);
  todayTimer = setInterval(() => { if (view === 'today' && !document.hidden) loadToday(); }, 60000);
}

// ---------- аналитика ----------
async function loadStats() {
  const q = `days=${$('#days').value}&loc=${$('#loc').value}`;
  const r = await A('/api/admin/stats?' + q);
  if (r.status === 401 || r.status === 429) return logout();
  renderStats(await r.json());
  renderSupplies(q);
}
// расходники: что закончилось сейчас и что заканчивается чаще всего (бариста отмечают в стоп-листе)
async function renderSupplies(q) {
  const r = await A('/api/admin/supplies?' + q);
  if (!r.ok || view !== 'stats') return;
  const s = await r.json();
  const lvl = l => l === 'out' ? `<b style="color:var(--red)">${t('su.out')}</b>` : t('su.low');
  const qty = x => x.qty !== null && x.qty !== undefined ? ` · ${num(x.qty)} ${esc(x.unit)}` : '';
  const wait = m => m < 60 ? t('su.wait.m', { n: m }) : t('su.wait.h', { n: Math.round(m / 6) / 10 });
  const card = document.createElement('div');
  card.className = 'grid'; card.id = 'supCard';
  card.innerHTML = `<div class="card"><h2>${t('su.now')}</h2>${s.now.length ? `<div class="list">${s.now.map(x => `<div class="r"><span>${esc(x.name)}${qty(x)}<small style="display:block;color:var(--muted);font-weight:500">${esc(locName(x.locationId))} · ${esc(x.by)} · ${dt(x.since)}</small></span><i>${lvl(x.level)}</i></div>`).join('')}</div>` : `<p class="empty">${t('su.allok')}</p>`}</div>
    <div class="card"><h2>${t('su.often')}</h2>${s.often.length ? `<div class="list">${s.often.slice(0, 8).map(x => `<div class="r"><span>${esc(x.name)}</span><i>${[x.outs ? t('su.outs', { n: x.outs }) : '', x.lows ? t('su.lows', { n: x.lows }) : ''].filter(Boolean).join(' · ')}${x.avgWaitMin !== null ? '<br>' + wait(x.avgWaitMin) : ''}</i></div>`).join('')}</div>` : `<p class="empty">${t('su.nodata')}</p>`}
      <p class="empty" style="margin-top:10px">${t('su.where', { n: s.total })}</p></div>
    <div class="card"><h2>${t('sp.use.title')}</h2>${s.usage && s.usage.length ? `<div class="list">${s.usage.slice(0, 10).map(x => `<div class="r"><span>${esc(x.name)}<small style="display:block;color:var(--muted);font-weight:500">${t('sp.use.day', { n: qn(x.perDay), u: esc(x.unit) })}${x.daysLeft !== null ? ' · ' + t('sp.use.left', { n: x.daysLeft }) : ''}</small></span><i>${qn(x.used)} ${esc(x.unit)}</i></div>`).join('')}</div>` : `<p class="empty">${t('sp.use.none')}</p>`}
      <p class="empty" style="margin-top:10px">${t('sp.use.h')}</p></div>`;
  $('#supCard')?.remove();
  const kp = $('#view-stats .kpis');
  if (kp) kp.after(card); else $('#view-stats').appendChild(card);
}
function bars(arr, key, label) {
  const max = Math.max(1, ...arr.map(a => a[key]));
  return `<div class="bars">${arr.map(a => `<div style="height:${Math.max(2, a[key] / max * 100)}%" data-t="${esc(label(a))}"></div>`).join('')}</div>`;
}
const wd = i => new Date(2024, 0, 1 + i).toLocaleDateString(LOCALE, { weekday: 'short' });
const delta = d => d === null || d === undefined ? '' : `<span class="delta ${d >= 0 ? 'up' : 'down'}" title="${esc(tp('ad.vsprev'))}">${d >= 0 ? '▲' : '▼'} ${Math.abs(d)}%</span>`;
function insightText(i) {
  const v = { ...i.v };
  if (i.k === 'locLag') v.name = locName(v.id);
  if (i.k === 'weekday') { v.best = wd(v.best); v.worst = wd(v.worst); }
  if (i.k === 'amount' || v.amount !== undefined) v.amount = num(v.amount);
  return tp('in.' + i.k, v);
}
function heatmap(h) {
  const max = Math.max(1, ...h.flat());
  const hours = Array.from({ length: 24 }, (_, x) => `<span class="hh">${x % 3 === 0 ? x : ''}</span>`).join('');
  const rows = h.map((r, d) => `<i>${esc(wd(d))}</i>` + r.map((n, x) => `<u style="opacity:${n ? 0.15 + n / max * 0.85 : 0.06}" title="${esc(wd(d))} ${x}:00 · ${n} ${esc(tp('ad.ord'))}"></u>`).join('')).join('');
  return `<div class="heat"><i></i>${hours}${rows}</div>`;
}
function renderStats(s) {
  const tt = s.totals, c = s.club, rv = s.reviews || { count: 0, avg: 0 };
  const total = tt.online + tt.cash || 1;
  const topMax = Math.max(1, ...s.topItems.map(i => i.qty));
  $('#view-stats').innerHTML = `
  ${s.insights.length ? `<div class="card" style="margin-bottom:16px"><h2>${t('ad.insights')}</h2><div class="insights">${s.insights.map(i => `<div class="ins ${i.sev}">${esc(insightText(i))}</div>`).join('')}</div></div>` : ''}
  <div class="kpis">
    <div class="kpi"><span>${t('ad.revenue')}</span><b>${fmt(tt.revenue)}${delta(tt.delta.revenue)}</b><small>${t('ad.revenue.s')}</small></div>
    <div class="kpi"><span>${t('ad.orders')}</span><b>${num(tt.orders)}${delta(tt.delta.orders)}</b><small>${t('ad.orders.s')}</small></div>
    <div class="kpi"><span>${t('ad.avg')}</span><b>${fmt(tt.avgCheck)}${delta(tt.delta.avgCheck)}</b></div>
    <div class="kpi"><span>${t('ad.money')}</span><b>${fmt(tt.money)}</b><small>${t('ad.money.s', { n: fmt(tt.bonusSpent) })}</small></div>
    <div class="kpi"><span>${t('ad.clubshare')}</span><b>${tt.orders ? Math.round(tt.members / tt.orders * 100) : 0}%</b><small>${t('ad.clubshare.s', { a: num(tt.members), b: num(tt.orders) })}</small></div>
    <div class="kpi"><span>${t('ad.members')}</span><b>${num(c.totalMembers)}</b><small>${t('ad.members.s', { a: num(c.newMembers), b: num(c.repeatMembers) })}</small></div>
    <div class="kpi"><span>${t('ad.bonus')}</span><b>${num(c.bonusOutstanding)}</b><small>${t('ad.bonus.s', { n: num(tt.cashbackAccrued) })}</small></div>
    <div class="kpi"><span>${t('ad.rating')}</span><b>${rv.count ? rv.avg.toFixed(1) : '—'}</b><small>${t('ad.rating.s', { n: num(rv.count) })}</small></div>
    <div class="kpi"><span>${t('ad.sla')}</span><b>${tt.avgPrepMin ? tt.avgPrepMin + ' min' : '—'}</b><small>${t('ad.sla.s', { n: s.sla })}</small></div>
    <div class="kpi"><span>${t('ad.attach')}</span><b>${s.upsell.attach === null ? '—' : s.upsell.attach + '%'}</b><small>${t('ad.attach.s')}</small></div>
    <div class="kpi"><span>${t('ad.ret')}</span><b>${c.retention30 === null ? '—' : c.retention30 + '%'}</b><small>${c.retention30 === null ? t('ad.na') : t('ad.ret.s', { n: num(c.cohortSize) })}</small></div>
    <div class="kpi"><span>${t('ad.cancel')}</span><b>${tt.cancelRate}%</b><small>${t('ad.cancel.s')}</small></div>
  </div>
  ${!tt.orders ? `<p class="empty" style="margin-top:20px">${t('ad.none')}</p>` : `
  <div class="grid">
    <div class="card wide"><h2>${t('ad.byday')}</h2>${bars(s.byDay, 'revenue', d => `${d.date}: ${fmt(d.revenue)}, ${d.orders} ${tp('ad.ord')}`)}
      <div class="axis"><span>${s.byDay[0].date}</span><span>${s.byDay[s.byDay.length - 1].date}</span></div></div>
    <div class="card wide"><h2>${t('ad.heat')}</h2>${heatmap(s.heat)}</div>
    <div class="card"><h2>${t('ad.byhour')}</h2>${bars(s.byHour, 'orders', h => `${h.hour}:00, ${h.orders} ${tp('ad.ord')}`)}
      <div class="axis"><span>0:00</span><span>6:00</span><span>12:00</span><span>18:00</span><span>23:00</span></div></div>
    <div class="card"><h2>${t('ad.cats')}</h2><div class="list">${s.categoryMix.map(k => `<div><div class="r"><span>${esc(k.name)}</span><i>${k.share}% · ${fmt(k.revenue)}</i></div><div class="meter"><div style="width:${k.share}%"></div></div></div>`).join('')}</div></div>
    <div class="card"><h2>${t('ad.paytype')}</h2>
      <div class="list"><div class="r"><span>${t('ad.online')}</span><i>${num(tt.online)} · ${Math.round(tt.online / total * 100)}%</i></div><div class="meter"><div style="width:${tt.online / total * 100}%"></div></div>
      <div class="r" style="margin-top:8px"><span>${t('ad.cash')}</span><i>${num(tt.cash)} · ${Math.round(tt.cash / total * 100)}%</i></div><div class="meter"><div style="width:${tt.cash / total * 100}%"></div></div></div></div>
    <div class="card"><h2>${t('ad.top')}</h2><div class="list">${s.topItems.map(i => `<div><div class="r"><span>${esc(itemLabel(i))}</span><i>${num(i.qty)} ${t('ad.pcs')} · ${fmt(i.revenue)}</i></div><div class="meter"><div style="width:${i.qty / topMax * 100}%"></div></div></div>`).join('')}</div></div>
    <div class="card wide"><h2>${t('ad.byloc')}</h2><div class="list">${s.byLocation.map(l => `<div class="r"><span>${esc(locName(l.id))}${l.rating ? ' · ★ ' + l.rating : ''}</span><i>${num(l.orders)} ${t('ad.ord')} · ${fmt(l.revenue)}${l.revenuePerOpenHour ? ' · ' + fmt(l.revenuePerOpenHour) + ' ' + t('ad.revloc') : ''}</i></div>`).join('')}</div></div>
    ${(s.staff && s.staff.length) ? `<div class="card wide"><h2>${t('ad.bybarista')}</h2><div class="list">${s.staff.map(b => `<div class="r"><span>${esc(b.name)}</span><i>${num(b.orders)} ${t('ad.ord')} · ${tp('ad.avgmin', { n: b.avgMin })}</i></div>`).join('')}</div></div>` : ''}
  </div>`}`;
}

// ---------- сотрудники ----------
let newPinMsg = '';
async function loadStaff() {
  const [sr, shr] = await Promise.all([A('/api/admin/staff'), A('/api/admin/shifts?days=7')]);
  if (sr.status === 401 || sr.status === 429) return logout();
  renderStaff(await sr.json(), await shr.json());
}
function renderStaff(list, shifts) {
  $('#view-staff').innerHTML = `
    ${newPinMsg ? `<div class="pinbox">${newPinMsg}</div>` : ''}
    <div class="card">
      <h2>${t('sf.add')}</h2>
      <form class="addform" id="addForm">
        <label>${t('sf.name')}<input name="name" maxlength="40" required></label>
        <label>${t('sf.role')}<select name="role"><option value="barista">${t('sf.barista')}</option><option value="manager">${t('sf.manager')}</option><option value="seller">${t('sf.seller')}</option></select></label>
        <label>${t('sf.home')}<select name="loc"><option value="">${t('sf.nohome')}</option>${Object.values(LOCS).map(l => `<option value="${l.id}">${esc(tr(l, 'address'))}</option>`).join('')}</select></label>
        <label>${t('sf.pin')}<input name="pin" inputmode="numeric" maxlength="8" autocomplete="off"></label>
        <button class="btn" type="submit">${ic('users')} ${t('sf.create')}</button>
      </form>
    </div>
    <div class="card" style="margin-top:16px">
      <h2>${t('sf.title')}</h2>
      ${list.map(s => `<div class="staff-row">
        <div class="nm">${esc(s.name)} <span class="badge ${s.role === 'manager' ? 'mgr' : 'off'}">${t('sf.' + s.role)}</span> ${s.active ? '' : `<span class="badge hid">${t('sf.inactive')}</span>`}</div>
        <div class="meta">${s.onShift ? `<span class="badge on">${t('sf.onshift')}</span> ${esc(locName(s.onShift))}` : `<span class="badge off">${t('sf.offshift')}</span>`}
          · ${s.lastShift ? `${t('sf.lastshift')}: ${dt(s.lastShift)}` : t('sf.never')} · ${t('sf.handled', { n: s.handled30 })}</div>
        <select class="homesel" data-home="${s.id}" aria-label="${esc(tp('sf.home'))}"><option value="">${t('sf.nohome')}</option>${Object.values(LOCS).map(l => `<option value="${l.id}"${s.locationId === l.id ? ' selected' : ''}>${esc(tr(l, 'address'))}</option>`).join('')}</select>
        <button class="btn sec sm" data-showpin="${s.id}">${ic('eye')} ${t('sf.showpin')}</button>
        <button class="btn sec sm" data-act="reset" data-id="${s.id}">${ic('key-round')} ${t('sf.reset')}</button>
        <button class="btn ${s.active ? 'danger' : 'sec'} sm" data-act="${s.active ? 'off' : 'on'}" data-id="${s.id}">${s.active ? t('sf.deactivate') : t('sf.activate')}</button>
      </div>`).join('')}
    </div>
    <div class="card" style="margin-top:16px">
      <h2>${t('sf.shifts')}</h2>
      ${shifts.length ? `<div class="tw"><table class="t"><thead><tr><th>${t('sf.col.staff')}</th><th>${t('sf.col.loc')}</th><th>${t('sf.col.start')}</th><th>${t('sf.col.end')}</th><th>${t('sf.col.orders')}</th></tr></thead><tbody>
        ${shifts.map(x => `<tr><td>${esc(x.name)}</td><td>${esc(locName(x.locationId))}</td><td>${dt(x.startedAt)}</td><td>${x.endedAt ? dt(x.endedAt) : `<span class="badge on">${t('sf.ongoing')}</span>`}</td><td>${num(x.orders)}</td></tr>`).join('')}
      </tbody></table></div>` : `<p class="empty">—</p>`}
    </div>`;
  $('#addForm').onsubmit = async e => {
    e.preventDefault(); const f = e.target;
    const r = await A('/api/admin/staff', { method: 'POST', body: JSON.stringify({ name: f.name.value, role: f.role.value, locationId: f.loc.value, pin: f.pin.value }) });
    const d = await r.json();
    if (!r.ok) { say(d.error || 'Error'); return; }
    newPinMsg = tp('sf.pinis', { name: esc(f.name.value), pin: '@@' + d.pin + '@@' }).replace(/@@(\d+)@@/, '<b>$1</b>');
    loadStaff();
  };
  document.querySelectorAll('[data-showpin]').forEach(b => b.onclick = async () => {
    const row = list.find(x => String(x.id) === b.dataset.showpin);
    const d = await (await A('/api/admin/staff/' + b.dataset.showpin + '/pin')).json();
    newPinMsg = d.pin ? tp('sf.pinis', { name: esc(row.name), pin: '@@' + d.pin + '@@' }).replace(/@@(\d+)@@/, '<b>$1</b>') : esc(tp('sf.pinunknown', { name: row.name }));
    loadStaff();
  });
  document.querySelectorAll('[data-home]').forEach(sel => sel.onchange = async () => {
    await A('/api/admin/staff/' + sel.dataset.home, { method: 'PATCH', body: JSON.stringify({ locationId: sel.value }) });
    newPinMsg = esc(tp('sf.moved'));
    loadStaff();
  });
  document.querySelectorAll('[data-act]').forEach(b => b.onclick = async () => {
    const id = b.dataset.id, act = b.dataset.act, row = list.find(x => String(x.id) === id);
    if (act === 'reset' && !(await ask(tp('sf.confirmreset'), { ok: tp('dlg.reset'), danger: true }))) return;
    const body = act === 'reset' ? { resetPin: true } : { active: act === 'on' };
    const r = await A('/api/admin/staff/' + id, { method: 'PATCH', body: JSON.stringify(body) });
    const d = await r.json();
    if (d.pin) newPinMsg = tp('sf.pinis', { name: esc(row.name), pin: '@@' + d.pin + '@@' }).replace(/@@(\d+)@@/, '<b>$1</b>');
    loadStaff();
  });
}

// ---------- отзывы ----------
async function loadReviews() {
  const r = await A('/api/admin/reviews');
  if (r.status === 401 || r.status === 429) return logout();
  renderReviews(await r.json());
}
function renderReviews(list) {
  $('#view-reviews').innerHTML = `<div class="card"><h2>${t('rw.title')}</h2>${list.length ? list.map(r => `
    <div class="rv" data-id="${r.id}">
      <div class="rv-top"><span class="st">${stars(r.rating)}</span><span>${esc(r.name || '—')}</span><small>${esc(locName(r.locationId))} · ${t('rw.order', { n: r.orderNumber })} · ${dt(r.createdAt)}</small>${r.status === 'hidden' ? `<span class="badge hid">${t('rw.hidden')}</span>` : ''}</div>
      ${r.text ? `<p>${esc(r.text)}</p>` : ''}
      <textarea placeholder="${esc(tp('rw.replyph'))}" maxlength="500">${esc(r.reply)}</textarea>
      <div class="row"><button class="btn sm" data-save>${t('rw.save')}</button>
      <button class="btn sec sm" data-toggle="${r.status === 'hidden' ? 'published' : 'hidden'}">${ic(r.status === 'hidden' ? 'eye' : 'eye-off')} ${r.status === 'hidden' ? t('rw.show') : t('rw.hide')}</button></div>
    </div>`).join('') : `<p class="empty">${t('rw.none')}</p>`}</div>`;
  document.querySelectorAll('.rv').forEach(el => {
    const id = el.dataset.id;
    el.querySelector('[data-save]').onclick = async () => { await A('/api/admin/reviews/' + id, { method: 'PATCH', body: JSON.stringify({ reply: el.querySelector('textarea').value }) }); loadReviews(); };
    el.querySelector('[data-toggle]').onclick = async e => { await A('/api/admin/reviews/' + id, { method: 'PATCH', body: JSON.stringify({ status: e.currentTarget.dataset.toggle }) }); loadReviews(); };
  });
}

// ---------- рассылки в push ----------
const BC_LINKS = [['/', 'bc.url.home'], ['/#menu', 'bc.url.menu'], ['/#fall', 'bc.url.fall'], ['/?club=1', 'bc.url.club']];
async function loadNews() {
  const r = await A('/api/admin/broadcasts');
  if (r.status === 401 || r.status === 429) return logout();
  const d = await r.json();
  const fields = l => `<fieldset class="bclang"><legend>${t('bc.lang.' + l)}</legend>
      <input name="${l}-title" maxlength="60" placeholder="${esc(tp('bc.f.title'))}" ${l === 'ru' ? 'required' : ''}>
      <textarea name="${l}-body" maxlength="180" placeholder="${esc(tp('bc.f.body'))}" ${l === 'ru' ? 'required' : ''}></textarea></fieldset>`;
  $('#view-news').innerHTML = `<div class="grid">
    <div class="card"><h2>${t('bc.title')}</h2>
      <p class="empty" style="margin-bottom:12px">${t('bc.hint', { n: 3 })}</p>
      <div class="kpis" style="margin-bottom:14px"><div class="kpi"><span>${esc(tp('bc.audience', { n: '' }).replace(/[:\s]+$/, ''))}</span><b>${num(d.audience)}</b><small>${t('bc.devices', { n: num(d.devices) })}</small></div>
        <div class="kpi"><span>${esc(tp('bc.left', { n: '' }).replace(/[:\s]+$/, ''))}</span><b>${d.left}</b></div></div>
      ${d.audience ? '' : `<div class="warnbox">${t('bc.empty')}</div>`}
      <form class="bcform" id="bcForm">
        ${['ru', 'kk', 'en'].map(fields).join('')}
        <label>${t('bc.f.url')}<select name="url">${BC_LINKS.map(([u, k]) => `<option value="${u}">${esc(tp(k))}</option>`).join('')}</select></label>
        <div><div class="empty" style="margin-bottom:6px">${t('bc.preview')}</div><div class="bcprev"><img src="/icons/icon-192.png" alt=""><div><b id="pvT">…</b><span id="pvB"></span></div></div></div>
        <div class="err" id="bcErr" style="color:var(--red);font-weight:700"></div>
        <button class="btn" type="submit" ${d.left && d.audience ? '' : 'disabled'}>${ic('megaphone')} ${t('bc.send')}</button>
      </form></div>
    <div class="card"><h2>${t('bc.history')}</h2>${d.items.length ? d.items.map(b => `<div class="bcrow"><b>${esc(b.title)}</b><span>${esc(b.body)}</span>
      <small>${dt(b.createdAt)} · ${b.done ? t('bc.stat', { s: num(b.sent), a: num(b.audience) }) : t('bc.sending')}</small></div>`).join('') : `<p class="empty">${t('bc.none')}</p>`}</div>
  </div>`;
  const f = $('#bcForm');
  const preview = () => { $('#pvT').textContent = f['ru-title'].value || '…'; $('#pvB').textContent = f['ru-body'].value; };
  f.oninput = preview; preview();
  f.onsubmit = async e => {
    e.preventDefault();
    if (!(await ask(tp('bc.confirm', { n: d.audience }), { ok: tp('dlg.send') }))) return;
    const texts = {};
    for (const l of ['ru', 'kk', 'en']) texts[l] = { title: f[l + '-title'].value, body: f[l + '-body'].value };
    const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
    const res = await A('/api/admin/broadcasts', { method: 'POST', body: JSON.stringify({ texts, url: f.url.value }) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) { $('#bcErr').textContent = out.error || tp('mn.err'); btn.disabled = false; return; }
    loadNews();
    setTimeout(() => { if (view === 'news') loadNews(); }, 4000); // счётчик доставки обновится, когда рассылка уйдёт
  };
}

// ---------- меню и цены ----------
async function loadMenu() {
  const r = await A('/api/admin/menu');
  if (r.status === 401 || r.status === 429) return logout();
  const cats = await r.json();
  $('#view-menu').innerHTML = `<div class="card"><h2>${t('mn.title')}</h2><p class="empty" style="margin-bottom:10px">${t('mn.hint')}</p>
    <form class="addform" id="addItem" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin-bottom:8px">
      <label>${t('mn.f.name')}<input name="name" required maxlength="80"></label>
      <label>${t('mn.f.kk')}<input name="kk" maxlength="80"></label>
      <label>${t('mn.f.en')}<input name="en" maxlength="80"></label>
      <label>${t('mn.f.cat')}<select name="cat">${cats.map(c => `<option value="${c.id}">${esc(tr(c, 'name'))}</option>`).join('')}</select></label>
      <label>${t('mn.f.size')}<input name="size" maxlength="20"></label>
      <label>${t('mn.f.price')}<input name="price" type="number" min="1" step="1" required></label>
      <button class="btn">${ic('plus')} ${t('mn.add')}</button></form><p class="loginErr" id="addErr" style="color:var(--red);font-weight:700"></p>
    ${cats.map(c => `<h3 style="margin:18px 0 4px;font-family:var(--serif)">${esc(tr(c, 'name'))}</h3>${c.items.map(i => `
    <div class="mrow" data-id="${i.id}"><div class="nm">${esc(tr(i, 'name'))}${i.hidden ? ` <small>${t('mn.hidden')}</small>` : ''}${i.custom ? ` <small>${t('mn.custom')}</small>` : ''}</div>
      ${i.variants.map((v, idx) => `<label style="font-size:.75rem;font-weight:700;color:var(--muted)">${esc(v.label || '')}<br><input type="number" min="1" step="1" data-v="${idx}" data-base="${v.base ?? ''}" value="${v.price ?? ''}" placeholder="${esc(tp('mn.noprice'))}" class="${v.overridden ? 'mod' : ''}"></label>`).join('')}
      <button class="btn sm" data-save>${t('mn.save')}</button>
      <button class="btn sec sm" data-reset>${t('mn.reset')}</button>
      <button class="btn sec sm" data-hide="${i.hidden ? 0 : 1}">${i.hidden ? t('mn.show') : t('mn.hide')}</button>${i.custom ? `<button class="btn danger sm" data-del data-name="${esc(i.name)}">${ic('trash-2')} ${t('mn.del')}</button>` : ''}</div>`).join('')}`).join('')}</div>`;
  $('#addItem').onsubmit = async e => {
    e.preventDefault(); const f = e.target;
    const r = await A('/api/admin/menu/items', { method: 'POST', body: JSON.stringify({ category: f.cat.value, name: f.name.value, name_kk: f.kk.value, name_en: f.en.value, variants: [{ label: f.size.value, price: Math.round(+f.price.value) }] }) });
    if (r.ok) loadMenu(); else $('#addErr').textContent = (await r.json().catch(() => ({}))).error || tp('mn.err');
  };
  document.querySelectorAll('#view-menu .mrow').forEach(row => {
    const id = row.dataset.id;
    const patch = async body => { await A('/api/admin/menu/items/' + id, { method: 'PATCH', body: JSON.stringify(body) }); loadMenu(); };
    row.querySelector('[data-save]').onclick = () => patch({ variants: [...row.querySelectorAll('input')].map(inp => inp.value === '' || +inp.value === +inp.dataset.base ? null : Math.round(+inp.value)) });
    row.querySelector('[data-reset]').onclick = () => patch({ variants: [...row.querySelectorAll('input')].map(() => null) });
    const del = row.querySelector('[data-del]');
    if (del) del.onclick = async () => { if (!(await ask(tp('mn.delask', { n: del.dataset.name }), { ok: tp('dlg.delete'), danger: true }))) return; await A('/api/admin/menu/items/' + id, { method: 'DELETE' }); loadMenu(); };
    row.querySelector('[data-hide]').onclick = e => patch({ hidden: e.currentTarget.dataset.hide === '1' });
  });
}

// ---------- система ----------
async function loadSys() {
  const [hr, ar] = await Promise.all([A('/api/admin/health'), A('/api/admin/audit?limit=40')]);
  if (hr.status === 401 || hr.status === 429) return logout();
  const h = await hr.json(), log = await ar.json();
  const up = h.uptimeSec >= 3600 ? Math.floor(h.uptimeSec / 3600) + ' h' : Math.floor(h.uptimeSec / 60) + ' min';
  $('#view-sys').innerHTML = `<div class="grid">
    <div class="card wide"><h2>${t('sy.title')}</h2>
      ${h.warnings.length ? h.warnings.map(w => `<div class="warnbox">${esc(tp('sy.w.' + w))}</div>`).join('') : `<div class="okbox">${t('sy.ok')}</div>`}
      <div class="list" style="margin-top:12px">
        <div class="r"><span>${t('sy.uptime')}</span><i>${up} · Node ${esc(h.node)}</i></div>
        <div class="r"><span>${t('sy.db')}</span><i>${num(h.dbSizeKb)} KB</i></div>
        <div class="r"><span>${t('sy.orders')}</span><i>${num(h.orders)}</i></div>
        <div class="r"><span>${t('sy.customers')}</span><i>${num(h.customers)}</i></div>
        <div class="r"><span>${t('sy.off')}</span><i>${!h.offsite.enabled ? t('sy.off.off') : h.offsite.ok === null ? t('sy.off.wait') : h.offsite.ok ? t('sy.off.ok', { t: dt(h.offsite.at) }) : t('sy.off.fail')}</i></div>
        <div class="r"><span>${t('sy.backup')}</span><i>${h.lastBackup ? dt(h.lastBackup) : t('sy.never')}</i></div>
      </div>
      <p style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap"><button class="btn" id="bk">${t('sy.download')}</button>${h.offsite.enabled ? `<button class="btn sec" id="offnow">${t('sy.off.now')}</button>` : ''}</p></div>
    <div class="card wide"><h2>${t('sy.audit')}</h2>${log.length ? log.map(l => `<div class="logrow"><b>${dt(l.at)}</b><span>${esc(l.actor)}</span>${esc(l.action)} ${esc(l.detail)}</div>`).join('') : `<p class="empty">${t('sy.audit.none')}</p>`}</div></div>`;
  const dm = await A('/api/admin/demo').then(r => r.ok ? r.json() : null).catch(() => null);
  $('#view-sys .grid').insertAdjacentHTML('afterbegin', demoCard(dm) + appCard() + `<div class="card wide" id="secCard"><h2>${t('sec.title')}</h2><p class="empty">…</p></div>`);
  loadSecurity();
  bindAppInstall();
  bindDemo();
  if ($('#offnow')) $('#offnow').onclick = async () => { $('#offnow').disabled = true; await A('/api/admin/offsite', { method: 'POST' }); loadSys(); };
  $('#bk').onclick = async () => {
    const r = await A('/api/admin/backup');
    const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = 'alpha-backup.db'; document.body.appendChild(a); a.click(); a.remove();
  };
}

// ---------- демо-данные для показа клиенту ----------
function demoCard(dm) {
  if (!dm || (!dm.allowed && !dm.present)) return '';
  return `<div class="card wide" id="demoCard"><h2>${t('dm.title')}</h2><div class="instsd">
    <p class="empty">${t('dm.why')}</p>
    <p><b>${dm.present ? t('dm.now', { a: dm.orders, b: dm.shopOrders }) : t('dm.empty')}</b></p>
    ${dm.real ? `<div class="warnbox">${t('dm.real', { n: dm.real })}</div>` : ''}
    <p style="display:flex;gap:10px;flex-wrap:wrap">${dm.allowed ? `<button class="btn" id="dmSeed" type="button">${t(dm.present ? 'dm.refill' : 'dm.fill')}</button>` : ''}${dm.present ? `<button class="btn sec" id="dmClear" type="button">${t('dm.clear')}</button>` : ''}</p>
    <p class="err" id="dmErr"></p></div></div>`;
}
function bindDemo() {
  const act = async (action, q) => {
    if (q && !(await ask(tp(q), { ok: tp(action === 'clear' ? 'dm.clear' : 'dm.fill'), danger: action === 'clear' }))) return;
    try {
      const r = await A('/api/admin/demo', { method: 'POST', body: JSON.stringify({ action }) }); const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Error');
      await say(tp(action === 'clear' ? 'dm.cleared' : 'dm.filled')); loadSys();
    } catch (ex) { const e = $('#dmErr'); if (e) e.textContent = ex.message; }
  };
  if ($('#dmSeed')) $('#dmSeed').onclick = () => act('seed', 'dm.seedq');
  if ($('#dmClear')) $('#dmClear').onclick = () => act('clear', 'dm.clearq');
}

// ---------- кабинет на главном экране телефона ----------
const APPK = () => { const m = window.ADMIN_APP ? window.ADMIN_APP.mode() : 'desktop'; return m === 'ios' || m === 'android' ? m : m === 'desktop' ? 'desktop' : m; };
function installSteps(m) {
  if (m === 'ios') return `<ol><li>${t('app.ios1')}</li><li>${t('app.ios2')}</li><li>${t('app.ios3')}</li></ol>`;
  if (m === 'android') return `<ol><li>${t('app.and1')}</li><li>${t('app.and2')}</li></ol>`;
  return `<p class="empty">${t('app.desk')}</p>`;
}
function appCard() {
  const m = APPK();
  return `<div class="card wide" id="appCard"><h2>${t('app.title')}</h2><div class="instsd">
    ${m === 'installed' ? `<div class="okbox">${t('app.done')}</div>` : `<p class="empty">${t('app.why')}</p>${m === 'prompt' ? `<p><button class="btn" id="appInstall">${t('app.btn')}</button></p>` : installSteps(m)}`}
    <p class="empty">${t('app.note')}</p></div></div>`;
}
// плашка сверху: показывается на телефоне, пока кабинет не добавлен на экран (закрывается крестиком навсегда)
function showInstallBar() {
  const A = window.ADMIN_APP, bar = $('#instBar');
  if (!A || !bar) return;
  const m = A.mode();
  if (m === 'installed' || !A.touch || A.bannerDismissed()) { bar.hidden = true; return; }
  bar.innerHTML = `<span>${t(m === 'prompt' ? 'app.bar.prompt' : 'app.bar.manual')}</span>${m === 'prompt' ? `<button class="btn" id="barInstall" type="button">${t('app.btn')}</button>` : ''}<button class="x" id="barX" type="button" aria-label="×">×</button>`;
  bar.hidden = false;
  $('#barX').onclick = () => { A.dismissBanner(); bar.hidden = true; };
  if ($('#barInstall')) $('#barInstall').onclick = async () => { if (await A.install()) bar.hidden = true; };
}
document.addEventListener('adm:installable', () => { showInstallBar(); const c = $('#appCard'); if (c) c.outerHTML = appCard(); bindAppInstall(); });
document.addEventListener('adm:installed', () => { showInstallBar(); const c = $('#appCard'); if (c) c.outerHTML = appCard(); });
function bindAppInstall() { const b = $('#appInstall'); if (b) b.onclick = async () => { await window.ADMIN_APP.install(); const c = $('#appCard'); if (c) c.outerHTML = appCard(); }; }

// ---------- безопасность: код из телефона для владельца и устройства персонала ----------
let tfSetup = null; // { secret, uri } пока владелец подключает телефон
async function loadSecurity() {
  const [tf, dv] = await Promise.all([A('/api/admin/2fa').then(r => r.json()), A('/api/admin/devices').then(r => r.json())]);
  const ago = ts => dt(ts);
  const twoFa = `<div class="secrow"><h3>${t('tf.title')} <span class="tag ${tf.active ? 'on' : ''}">${t(tf.active ? 'sec.on' : 'sec.off')}</span></h3>
    ${tf.envOff ? `<div class="warnbox">${t('tf.envoff')}</div>` : ''}
    <p>${t('tf.why')}</p>
    ${tf.enabled && !tf.envOff ? `<div class="tfcode"><input id="tfOffCode" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="one-time-code"><button class="btn sec" id="tfOff">${t('tf.disable')}</button></div><p>${t('tf.lost')}</p>`
      : tfSetup ? `<ol><li>${t('tf.s1')}</li><li>${t('tf.s2')}<div class="tfqr" style="margin-top:8px">${qrSvg(tfSetup.uri)}<div>${t('tf.manual')}<br><span class="tfkey">${esc(tfSetup.secret.replace(/(.{4})/g, '$1 ').trim())}</span></div></div></li>
          <li>${t('tf.s3')}<div class="tfcode" style="margin-top:8px"><input id="tfCode" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="one-time-code"><button class="btn" id="tfOn">${t('tf.enable')}</button></div></li></ol>`
      : `<p><button class="btn" id="tfStart">${t('tf.start')}</button></p>`}
    <p class="err" id="tfErr"></p></div>`;
  const devs = `<div class="secrow"><h3>${t('dv.title')} <span class="tag ${dv.only ? 'on' : ''}">${t(dv.only ? 'dv.only.on' : 'sec.off')}</span></h3>
    <p>${t('dv.why')}</p>
    <ol><li>${t('dv.s1')}</li><li>${t('dv.s2')}</li><li>${t('dv.s3')}</li></ol>
    <label class="switch"><input type="checkbox" id="dvOnly" ${dv.only ? 'checked' : ''}>${t('dv.only')}</label>
    <div class="devs">${dv.devices.length ? dv.devices.map(d => `<div class="dev ${d.approved ? 'ok' : ''}"><div><b>${esc(d.label)} · ${t('dv.code', { c: esc(d.code) })}</b>
        <small>${d.staff_name ? esc(d.staff_name) + ' · ' : ''}${t('dv.last', { t: ago(d.last_at) })}${d.approved ? ' · ' + t('dv.approved') : ''}</small></div>
        <div class="acts">${d.approved ? `<button class="btn sec" data-dvrev="${d.id}">${t('dv.revoke')}</button>` : `<button class="btn" data-dvok="${d.id}">${t('dv.approve')}</button>`}<button class="btn sec" data-dvdel="${d.id}" aria-label="${esc(tp('dlg.delete'))}">×</button></div></div>`).join('')
      : `<p class="empty">${t('dv.none')}</p>`}</div>
    <p class="err" id="dvErr"></p></div>`;
  const card = $('#secCard');
  if (!card) return;
  card.innerHTML = `<h2>${t('sec.title')}</h2>${twoFa}${devs}`;
  const err = (id, ex) => { $(id).textContent = ex; };
  const post = async (url, body, method = 'POST') => { const r = await A(url, { method, body: JSON.stringify(body || {}) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Error'); return j; };
  if ($('#tfStart')) $('#tfStart').onclick = async () => { try { tfSetup = await post('/api/admin/2fa/setup'); loadSecurity(); } catch (ex) { err('#tfErr', ex.message); } };
  if ($('#tfOn')) $('#tfOn').onclick = async () => {
    try { await post('/api/admin/2fa/enable', { code: $('#tfCode').value }); tfSetup = null; await say(tp('tf.done')); loadSecurity(); } catch (ex) { err('#tfErr', ex.message); }
  };
  if ($('#tfOff')) $('#tfOff').onclick = async () => {
    if (!(await ask(tp('tf.offq'), { ok: tp('tf.disable'), danger: true }))) return;
    try { await post('/api/admin/2fa/disable', { code: $('#tfOffCode').value }); loadSecurity(); } catch (ex) { err('#tfErr', ex.message); }
  };
  $('#dvOnly').onchange = async e => {
    const on = e.target.checked;
    if (on && !(await ask(tp('dv.onq'), { ok: tp('dv.only.on') }))) { e.target.checked = false; return; }
    try { await post('/api/admin/devices/mode', { only: on }); loadSecurity(); } catch (ex) { e.target.checked = !on; err('#dvErr', ex.message); }
  };
  card.querySelector('.devs').onclick = async e => {
    const b = e.target.closest('[data-dvok],[data-dvrev],[data-dvdel]'); if (!b) return;
    try {
      if (b.dataset.dvok) await post('/api/admin/devices/' + b.dataset.dvok, { approved: true }, 'PATCH');
      if (b.dataset.dvrev) await post('/api/admin/devices/' + b.dataset.dvrev, { approved: false }, 'PATCH');
      if (b.dataset.dvdel) { if (!(await ask(tp('dv.delq'), { ok: tp('dlg.delete'), danger: true }))) return; await post('/api/admin/devices/' + b.dataset.dvdel, {}, 'DELETE'); }
      loadSecurity();
    } catch (ex) { err('#dvErr', ex.message); }
  };
}

// ---------- вход ----------
function logout() { if (token) fetch('/api/admin/logout', { method: 'POST', headers: H() }).catch(() => {}); ST.removeItem('ds_atoken'); token = ''; $('#app').hidden = true; $('#login').hidden = false; }
async function start() {
  const [locs, menu] = await Promise.all([fetch('/api/locations').then(r => r.json()), fetch('/api/menu').then(r => r.json())]);
  locs.forEach(l => LOCS[l.id] = l);
  menu.categories.forEach(c => c.items.forEach(i => ITEMS[i.id] = i));
  $('#loc').innerHTML = `<option value="">${tp('ad.allloc')}</option>` + locs.map(l => `<option value="${l.id}">${esc(tr(l, 'address'))}</option>`).join('');
  $('#login').hidden = true; $('#app').hidden = false;
  try { const v = sessionStorage.getItem('ad_view'); if (ALL_VIEWS.includes(v)) view = v; } catch { /* ignore */ }
  show(view);
  showInstallBar();
}
$('#days').onchange = $('#loc').onchange = load;
$('#out').onclick = logout;
$('#csv').onclick = async e => {
  e.preventDefault();
  const r = await A('/api/admin/orders.csv?days=' + $('#days').value);
  if (!r.ok) return;
  const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = 'alpha-orders.csv'; document.body.appendChild(a); a.click(); a.remove();
};
$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  const r = await fetch('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: $('#pin').value, code: $('#code').value }) });
  if (r.ok) { token = (await r.json()).token; ST.setItem('ds_atoken', token); $('#code').value = ''; $('#loginErr').textContent = ''; start(); }
  else { $('#loginErr').textContent = r.status === 429 ? tp('ad.toomany') : tp($('#code').hidden ? 'st.badpin' : 'tf.bad'); $('#pin').value = ''; $('#code').value = ''; }
};
// включён второй шаг: показываем поле для кода из Google Authenticator
fetch('/api/admin/login-info').then(r => r.json()).then(i => { $('#code').hidden = !i.totp; }).catch(() => {});
if (token) A('/api/admin/stats?days=1').then(r => r.ok ? start() : logout());
