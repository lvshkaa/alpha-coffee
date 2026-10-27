// Шоурум для гостя: разделы, карточка товара (цвет, размер, наличие), корзина и оформление.
// Цены и остатки проверяет сервер; здесь только показ и удобство.
const $ = s => document.querySelector(s);
const { LANG } = window.I18N;
const fmt = n => n.toLocaleString('ru-RU').replace(/ /g, ' ') + ' ₸';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* приватный режим */ } }
};

let CAT = { categories: [], products: [] }, CONFIG = { onlinePayment: false };
// участница клуба на этом устройстве: бонусы онлайн можно тратить, если карта подтверждена на кассе
let ME = null;
// скидки (как на сервере): за крупный чек всем, постоянная только с картой, подтверждённой на кассе; берётся большая
let LOY = null;
const loyPct = () => (LOY && LOY.me && LOY.me.verified ? LOY.me.pct : 0);
const chkPct = () => (LOY && LOY.check && LOY.check.pct > 0 && total() >= LOY.check.from ? LOY.check.pct : 0);
const discPct = () => Math.max(loyPct(), chkPct());
const discAmt = () => Math.floor(total() * discPct() / 100);
const net = () => total() - discAmt();
const bonusMax = () => ME && ME.canSpendOnline && ME.customer ? Math.max(0, Math.min(ME.customer.bonus, Math.floor(net() * ((CONFIG.club && CONFIG.club.shopMaxBonusPercent) ?? 30) / 100))) : 0;
const bonusNow = () => (form.useBonus && form.payment !== 'reserve' ? bonusMax() : 0);
let current = 'all';
let cart = store.get('sh_cart', []);       // [{variantId, productId, qty, name, size, color, hex, price, photo, icon}]
let form = store.get('sh_form', { name: '', phone: '', delivery: 'pickup', address: '', comment: '', payment: 'online', agree: false });

// силуэты одежды для карточек без фото (тонкая линия, как знак ALPHA)
const SIL = {
  tee: '<path d="M8 3 3.5 6.5l2 3.5L8 9v12h8V9l2.5 1 2-3.5L16 3c-.8 1.4-2.2 2.2-4 2.2S8.8 4.4 8 3z"/>',
  longsleeve: '<path d="M8 3 4 6.2 2.5 19h2.8L7 9.5V21h10V9.5l1.7 9.5h2.8L20 6.2 16 3c-.8 1.4-2.2 2.2-4 2.2S8.8 4.4 8 3z"/>',
  hoodie: '<path d="M8 3 4 6.2 2.5 19h2.8L7 9.5V21h10V9.5l1.7 9.5h2.8L20 6.2 16 3"/><path d="M8 3c.3 3 1.8 4.6 4 4.6S15.7 6 16 3c-1.2-.8-2.5-1.2-4-1.2S9.2 2.2 8 3z"/><path d="M10.5 7.4v3M13.5 7.4v3M9 15.5h6"/>',
  pants: '<path d="M7 2.5h10l1.3 19h-4.2L12 9l-2.1 12.5H5.7z"/><path d="M7 5.5h10"/>',
  jacket: '<path d="M8.5 3 4 6.2 2.5 19.5h2.8L7 10v11h10V10l1.7 9.5h2.8L20 6.2 15.5 3 12 6.5z"/><path d="M12 6.5V21M9.5 13h1M13.5 13h1"/>',
  coat: '<path d="M8.5 2.5 4 5.5 2.5 21h3l1.2-9.5V22h10.6V11.5L18.5 21h3L20 5.5l-4.5-3L12 7z"/><path d="M12 7v15M9 15h1.5M13.5 15H15"/>',
  blazer: '<path d="M8.5 3 4 6 2.8 18h2.7l1.5-7.5V20h10V10.5l1.5 7.5h2.7L20 6l-4.5-3L12 10z"/><path d="M8.5 3 12 10l3.5-7M12 10v10M13.5 14.5h1"/>',
  dress: '<path d="M9 2.5v4L7 9l-3 12.5h16L17 9l-2-2.5v-4"/><path d="M9 6.5c1 .8 2 1.2 3 1.2s2-.4 3-1.2M7.3 9.5h9.4"/>',
  bag: '<path d="M4.5 8.5h15l-1.3 12.5H5.8z"/><path d="M8.5 8.5V7a3.5 3.5 0 0 1 7 0v1.5"/>',
  cap: '<path d="M3.5 13c0-4.4 3.8-7.5 8.5-7.5s8.5 3.1 8.5 7.5c0 1.6-3.8 2.5-8.5 2.5S3.5 14.6 3.5 13z"/><path d="M12 5.5V4"/>'
};
const INFO = () => CAT.info || {};
const origin = o => (o && o !== 'other' ? t('sh.origin.' + o) : '');
const sizeLabel = s => s || tp('sh.oneSize');
// ссылка в WhatsApp шоурума с готовым текстом про вещь: так проще спросить про размер и наличие
const waLink = text => INFO().whatsapp ? `https://wa.me/${encodeURIComponent(INFO().whatsapp)}?text=${encodeURIComponent(text)}` : '';
// цвет из базы попадает в style: пропускаем только #rgb / #rrggbb
const safeHex = h => (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(h || '') ? h : '#efe6d8');
const light = hex => { const h = (hex || '#efe6d8').replace('#', ''); const n = parseInt(h.length === 3 ? h.replace(/./g, c => c + c) : h, 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 150; };
function art(p, hex, cls) {
  const photo = p.photo ?? (p.photos && p.photos[0]);
  if (photo) return `<img src="${DS.url('/api/shop/photos/' + photo)}" alt="${esc(p.name)}" loading="lazy">`;
  const c = safeHex(hex || p.colors?.[0]?.hex);
  return `<svg class="sil ${cls || ''}" viewBox="0 0 24 24" fill="none" stroke="${light(c) ? '#5a1520' : '#f5eee6'}" stroke-width=".6" stroke-linejoin="round" aria-hidden="true">${SIL[p.icon] || SIL.tee}</svg>`;
}
const bgOf = (p, hex) => (p.photo ?? p.photos?.[0]) ? 'var(--cream-2)' : safeHex(hex || p.colors?.[0]?.hex);

// --- каталог ---
// избранное хранится на телефоне гостьи (без регистрации)
let favs = new Set(store.get('sh_favs', []));
const isFav = id => favs.has(id);
function toggleFav(id) {
  if (favs.has(id)) favs.delete(id); else { favs.add(id); toast(t('sh.fav.added')); }
  store.set('sh_favs', [...favs]);
  renderCats(); renderGrid(); if (PV && PV.id === id) renderPV();
}
const heart = id => `<button type="button" class="fav ${isFav(id) ? 'on' : ''}" data-fav="${id}" aria-pressed="${isFav(id)}" aria-label="${esc(tp(isFav(id) ? 'sh.fav.remove' : 'sh.fav.add'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.4-9.3-9.2C1.4 7.8 3.6 4.5 7 4.5c2 0 3.5 1.1 5 3 1.5-1.9 3-3 5-3 3.4 0 5.6 3.3 4.3 6.8-1.8 4.8-9.3 9.2-9.3 9.2z"/></svg></button>`;

// фильтры: размер в наличии, цена, сортировка (запоминаются на телефоне)
let filt = store.get('sh_filt', { size: '', price: '', sort: 'new' });
const PRICES = { 'p20': [0, 20000], 'p50': [20000, 50000], 'p100': [50000, 100000], 'p100+': [100000, Infinity] };
function renderFilters() {
  const order = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];
  const sizes = [...new Set(CAT.products.flatMap(p => p.sizesInStock || []).filter(Boolean))].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
  const sel = (id, opts, cur) => `<select id="${id}" class="fsel">${opts.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  $('#filters').innerHTML = `<div class="fsizes" role="group" aria-label="${esc(tp('sh.size'))}"><span>${t('sh.size')}:</span>${['', ...sizes].map(s => `<button type="button" class="fs ${s === filt.size ? 'on' : ''}" data-size="${esc(s)}">${s ? esc(s) : t('sh.all')}</button>`).join('')}</div>
    ${sel('fPrice', [['', tp('sh.f.anyprice')], ['p20', tp('sh.f.p20')], ['p50', tp('sh.f.p50')], ['p100', tp('sh.f.p100')], ['p100+', tp('sh.f.p100plus')]], filt.price)}
    ${sel('fSort', [['new', tp('sh.f.new')], ['cheap', tp('sh.f.cheap')], ['dear', tp('sh.f.dear')]], filt.sort)}`;
}
$('#filters').onclick = e => { const b = e.target.closest('[data-size]'); if (!b) return; filt.size = b.dataset.size; store.set('sh_filt', filt); renderFilters(); renderGrid(); };
$('#filters').onchange = e => { if (e.target.id === 'fPrice') filt.price = e.target.value; if (e.target.id === 'fSort') filt.sort = e.target.value; store.set('sh_filt', filt); renderGrid(); };

function renderCats() {
  const all = { id: 'all', name: t('sh.all'), count: CAT.products.length };
  const fresh = { id: 'new', name: t('sh.newCat'), count: CAT.products.filter(p => p.isNew).length };
  const fav = { id: 'fav', name: '♥ ' + t('sh.fav.cat'), count: CAT.products.filter(p => isFav(p.id)).length };
  $('#cats').innerHTML = [all, ...(fav.count ? [fav] : []), ...(fresh.count ? [fresh] : []), ...CAT.categories.filter(c => c.count)].map(c =>
    `<button type="button" class="cat ${c.id === current ? 'on' : ''}" data-cat="${esc(c.id)}">${esc(c.name)} <small>${c.count}</small></button>`).join('');
}
function renderGrid() {
  if (current === 'fav' && !CAT.products.some(p => isFav(p.id))) current = 'all';
  const range = PRICES[filt.price];
  let list = CAT.products.filter(p => current === 'all' || (current === 'new' ? p.isNew : current === 'fav' ? isFav(p.id) : p.category === current))
    .filter(p => !filt.size || (p.sizesInStock || []).includes(filt.size) || (p.sizesInStock || []).includes(''))
    .filter(p => !range || (p.price >= range[0] && p.price < range[1]));
  list = [...list].sort(filt.sort === 'cheap' ? (a, b) => a.price - b.price : filt.sort === 'dear' ? (a, b) => b.price - a.price : (a, b) => (b.isNew - a.isNew) || (b.createdAt - a.createdAt) || (b.id - a.id));
  $('#grid').innerHTML = list.length ? list.map(p => `<div class="card" data-p="${p.id}" role="button" tabindex="0" aria-label="${esc(p.name)}">
      <div class="pic" style="background:${bgOf(p)}">${art(p)}${!p.inStock ? `<span class="tag out">${t('sh.out')}</span>` : p.oldPrice ? `<span class="tag">${t('sh.sale')}</span>` : p.isNew ? `<span class="tag new">New</span>` : ''}${heart(p.id)}</div>
      ${p.origin && p.origin !== 'other' ? `<div class="orig">${origin(p.origin)}</div>` : ''}<h3>${esc(p.name)}</h3>
      <div class="price">${fmt(p.price)}${p.oldPrice ? `<s>${fmt(p.oldPrice)}</s>` : ''}</div>
      <div class="dots">${p.colors.map(c => `<i style="background:${safeHex(c.hex)}" title="${esc(c.name)}"></i>`).join('')}</div>
    </div>`).join('') : `<p class="empty">${t(current === 'fav' ? 'sh.fav.empty' : filt.size || filt.price ? 'sh.f.none' : 'sh.none')}</p>`;
}
$('#cats').onclick = e => {
  const b = e.target.closest('[data-cat]'); if (!b) return;
  current = b.dataset.cat; history.replaceState(null, '', current === 'all' ? location.pathname : '#cat=' + current);
  renderCats(); renderGrid();
};
$('#grid').onclick = e => {
  const f = e.target.closest('[data-fav]'); if (f) { e.stopPropagation(); return toggleFav(+f.dataset.fav); }
  const c = e.target.closest('[data-p]'); if (c) openProduct(+c.dataset.p);
};
$('#grid').onkeydown = e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-p]')) { e.preventDefault(); openProduct(+e.target.dataset.p); } };

// --- карточка товара ---
let PV = null, sel = { color: '', variantId: null, qty: 1, photo: 0 };
async function openProduct(id) {
  try { PV = await DS.api('/api/shop/products/' + id); } catch (e) { return toast(e.message); }
  const colors = [...new Set(PV.variants.map(v => v.color))];
  // первый цвет, в котором что-то есть
  sel = { color: colors.find(c => PV.variants.some(v => v.color === c && v.stock > 0)) || colors[0], variantId: null, wait: null, waitDone: false, qty: 1, photo: 0 };
  renderPV();
  $('#pv').classList.add('on'); $('#overlay').classList.add('on');
  history.replaceState(null, '', '#p=' + id);
}
function renderPV() {
  const p = PV, colors = [...new Map(p.variants.map(v => [v.color, v.hex])).entries()];
  const inColor = p.variants.filter(v => v.color === sel.color);
  // один размер (сумка, берет): выбирать нечего, вариант выбран сразу
  const oneSize = inColor.length === 1 && !inColor[0].size;
  if (oneSize && !sel.variantId && inColor[0].stock > 0) sel.variantId = inColor[0].id;
  const v = inColor.find(x => x.id === sel.variantId);
  const w = inColor.find(x => x.id === sel.wait); // размер, которого нет: форма «сообщить о поступлении»
  const wa = waLink(tp('sh.wa.text', { name: p.name, v: [sel.color, v ? sizeLabel(v.size) : ''].filter(Boolean).join(', '), url: location.origin + '/shop.html#p=' + p.id }));
  const hex = colors.find(([c]) => c === sel.color)?.[1];
  const main = p.photos.length ? `<img src="${DS.url('/api/shop/photos/' + p.photos[sel.photo])}" alt="${esc(p.name)}">` : art(p, hex);
  $('#pv').innerHTML = `<button type="button" class="x" id="pvClose" aria-label="${esc(tp('nav.close'))}">${ic('x')}</button>
    <div class="gal"><div class="main" style="background:${p.photos.length ? 'var(--cream-2)' : safeHex(hex)}">${main}</div>
      ${p.photos.length > 1 ? `<div class="thumbs">${p.photos.map((ph, i) => `<button type="button" data-ph="${i}" class="${i === sel.photo ? 'on' : ''}"><img src="${DS.url('/api/shop/photos/' + ph)}" alt=""></button>`).join('')}</div>` : ''}</div>
    <div class="info">
      <div class="eyebrow">${esc(p.categoryName)}${p.origin && p.origin !== 'other' ? ' · ' + origin(p.origin) : ''}${p.isNew ? ' · New' : ''}</div>
      <div class="ttl"><h2>${esc(p.name)}</h2>${heart(p.id)}</div>
      <div class="price">${fmt(p.price)}${p.oldPrice ? `<s>${fmt(p.oldPrice)}</s>` : ''}</div>
      <p class="desc">${esc(p.description)}</p>
      <div class="lbl-row">${t('sh.color')} <span>${esc(sel.color)}</span></div>
      <div class="swatches">${colors.map(([c, h]) => `<button type="button" class="sw ${c === sel.color ? 'on' : ''}" data-color="${esc(c)}" style="background:${safeHex(h)}" aria-label="${esc(c)}" title="${esc(c)}"></button>`).join('')}</div>
      <div class="lbl-row">${t('sh.size')} <span>${oneSize ? '' : v ? `<button type="button" class="linkbtn" id="sizeGuide">${t('sh.guide')}</button>` : t('sh.pick')}</span></div>
      <div class="sizes">${inColor.map(x => x.stock > 0
        ? `<button type="button" class="size ${x.id === sel.variantId ? 'on' : ''}" data-v="${x.id}">${esc(sizeLabel(x.size))}</button>`
        : `<button type="button" class="size out ${x.id === sel.wait ? 'on' : ''}" data-wv="${x.id}" title="${esc(tp('sh.w.title'))}">${esc(sizeLabel(x.size))}</button>`).join('')}</div>
      ${oneSize || v ? '' : `<button type="button" class="linkbtn" id="sizeGuide">${t('sh.guide')}</button>`}
      <div class="left">${v && v.stock <= 2 ? t('sh.left', { n: v.stock }) : inColor.every(x => !x.stock) ? t('sh.outColor') : inColor.some(x => !x.stock) && !w ? t('sh.w.hint') : ''}</div>
      ${w ? `<form class="waitf" id="waitForm" novalidate>
        <b>${t('sh.w.head', { v: esc([w.color, sizeLabel(w.size)].filter(Boolean).join(', ')) })}</b>
        <p>${t('sh.w.text')}</p>
        ${sel.waitDone ? `<p class="okmsg">${ic('check')} ${t('sh.w.ok')}</p>` : `<div class="waitrow"><input name="name" maxlength="60" autocomplete="name" placeholder="${esc(tp('cart.name'))}" value="${esc(form.name)}"><input name="phone" type="tel" autocomplete="tel" placeholder="+7 7__ ___ __ __" value="${esc(form.phone)}" required></div>
        <label class="consent"><input type="checkbox" name="agree"><span>${t('sh.w.consent')}</span></label>
        <p class="err" id="waitErr"></p>
        <button class="btn" type="submit">${ic('bell')} ${t('sh.w.btn')}</button>`}
      </form>` : ''}
      <div class="buyrow">
        <div class="qty"><button type="button" data-q="-1" aria-label="−">−</button><b>${sel.qty}</b><button type="button" data-q="1" aria-label="+">+</button></div>
        <button type="button" class="btn" id="addBtn" ${v ? '' : 'disabled'}>${ic('shopping-cart')} ${t('sh.add')}</button>
      </div>
      ${wa ? `<a class="wa" href="${esc(wa)}" target="_blank" rel="noopener">${ic('message-circle')} ${t('sh.wa.ask')}</a>` : ''}
      <div class="perks">
        <div>${ic('map-pin')} ${t('sh.perk.pickup', { h: esc(INFO().hours || '') })}</div>
        <div>${ic('truck')} ${t('sh.perk.delivery')}</div>
        <div>${ic('credit-card')} ${t('sh.perk.pay')}</div>
      </div>
    </div>`;
}
$('#pv').onclick = e => {
  if (e.target.closest('#pvClose')) return closeAll();
  const fv = e.target.closest('[data-fav]'); if (fv) return toggleFav(+fv.dataset.fav);
  const c = e.target.closest('[data-color]'); if (c) { sel.color = c.dataset.color; sel.variantId = null; sel.wait = null; sel.qty = 1; return renderPV(); }
  const s = e.target.closest('[data-v]'); if (s) { sel.variantId = +s.dataset.v; sel.wait = null; sel.qty = 1; return renderPV(); }
  const wv = e.target.closest('[data-wv]'); if (wv) { sel.wait = +wv.dataset.wv; sel.waitDone = false; sel.variantId = null; return renderPV(); }
  const ph = e.target.closest('[data-ph]'); if (ph) { sel.photo = +ph.dataset.ph; return renderPV(); }
  const q = e.target.closest('[data-q]');
  if (q) { const v = PV.variants.find(x => x.id === sel.variantId); sel.qty = Math.max(1, Math.min(v ? v.stock : 10, sel.qty + +q.dataset.q)); return renderPV(); }
  if (e.target.closest('#addBtn')) addToCart();
  if (e.target.closest('#sizeGuide')) $('#guide').hidden = false;
};
$('#pv').onsubmit = async e => {
  if (e.target.id !== 'waitForm') return;
  e.preventDefault();
  const f = e.target;
  if (!f.agree.checked) return ($('#waitErr').textContent = tp('sh.needConsent'));
  try {
    await DS.api('/api/shop/waitlist', { variantId: sel.wait, name: f.name.value, phone: f.phone.value, consent: true });
    form.name = f.name.value || form.name; form.phone = f.phone.value; store.set('sh_form', form);
    sel.waitDone = true; renderPV();
  } catch (ex) { $('#waitErr').textContent = ex.message; }
};
// таблица размеров: обхваты в сантиметрах
$('#guide').onclick = e => { if (e.target.id === 'guide' || e.target.closest('[data-close-guide]')) $('#guide').hidden = true; };
$('#guideBody').innerHTML = `<table class="gt"><thead><tr><th>${t('sh.size')}</th><th>RU</th><th>${t('sh.g.bust')}</th><th>${t('sh.g.waist')}</th><th>${t('sh.g.hips')}</th></tr></thead><tbody>
  ${[['XS', '40–42', '82–86', '62–66', '88–92'], ['S', '42–44', '86–90', '66–70', '92–96'], ['M', '44–46', '90–94', '70–74', '96–100'], ['L', '46–48', '94–98', '74–78', '100–104'], ['XL', '48–50', '98–102', '78–82', '104–108']]
    .map(r => `<tr>${r.map((c, i) => i ? `<td>${c}</td>` : `<th>${c}</th>`).join('')}</tr>`).join('')}</tbody></table>`;
function addToCart() {
  const v = PV.variants.find(x => x.id === sel.variantId); if (!v) return;
  const line = cart.find(l => l.variantId === v.id);
  const have = line ? line.qty : 0;
  if (have + sel.qty > v.stock) return toast(t('sh.left', { n: v.stock }));
  if (line) line.qty += sel.qty;
  else cart.push({ variantId: v.id, productId: PV.id, qty: sel.qty, name: PV.name, size: v.size, color: v.color, hex: v.hex, price: PV.price, photo: PV.photos[0] || null, icon: PV.icon, stock: v.stock });
  saveCart(); toast(t('sh.added', { name: PV.name }));
  const b = $('#cartBtn'); b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump');
  closeAll();
}

// --- корзина и оформление ---
const total = () => cart.reduce((s, l) => s + l.price * l.qty, 0);
function saveCart() { store.set('sh_cart', cart); $('#cartCount').textContent = cart.reduce((s, l) => s + l.qty, 0); }
function openCart() { renderCart(); $('#drawer').classList.add('on'); $('#overlay').classList.add('on'); }
function closeAll() {
  ['#drawer', '#pv', '#overlay'].forEach(s => $(s).classList.remove('on'));
  if (/^#p=/.test(location.hash)) history.replaceState(null, '', current === 'all' ? location.pathname : '#cat=' + current);
}
function renderCart() {
  const body = $('#cartBody');
  if (!cart.length) { body.innerHTML = `<p class="empty" style="text-align:center;padding:60px 0">${t('sh.empty')}</p>`; return; }
  const online = CONFIG.onlinePayment;
  if (!online) form.payment = 'cash';
  body.innerHTML = cart.map((l, i) => `<div class="line">
      <div class="th" style="background:${l.photo ? 'var(--cream-2)' : safeHex(l.hex)}">${art({ photo: l.photo, icon: l.icon, name: l.name }, l.hex)}</div>
      <div><div class="top"><span>${esc(l.name)}</span><span>${fmt(l.price * l.qty)}</span></div>
        <small>${esc([l.color, l.size].filter(Boolean).join(' · '))}</small>
        <div class="qty"><button type="button" data-i="${i}" data-d="-1">−</button><b>${l.qty}</b><button type="button" data-i="${i}" data-d="1">+</button></div></div>
    </div>`).join('') + `
    <div class="total"><span>${t('cart.total')}</span><span>${fmt(total())}</span></div>
    ${discAmt() ? `<div class="total sub disc"><span>${t('ld.line', { p: discPct() })} · ${discPct() === loyPct() ? t('ld.loyalYou') : t('ld.check', { s: fmt(LOY.check.from) })}</span><span>−${fmt(discAmt())}</span></div>${bonusNow() ? '' : `<div class="total"><span>${t('shb.topay')}</span><span>${fmt(net())}</span></div>`}` : ''}
    ${LOY && LOY.check && LOY.check.pct > loyPct() && total() < LOY.check.from ? `<div class="clubnote">${t('ld.upsellG', { s: fmt(LOY.check.from - total()), p: LOY.check.pct })}</div>` : ''}
    ${LOY && LOY.me && !LOY.me.verified && LOY.me.pct > 0 ? `<div class="clubnote">${t('ld.verify', { p: LOY.me.pct })}</div>` : ''}
    ${bonusMax() > 0 && form.payment !== 'reserve' ? `<label class="bonusrow"><input type="checkbox" id="useBonus" ${form.useBonus ? 'checked' : ''}><span>${t('shb.use', { n: bonusMax(), p: (CONFIG.club && CONFIG.club.shopMaxBonusPercent) ?? 30 })}</span></label>` : ''}
    ${bonusNow() ? `<div class="total sub"><span>${t('shb.minus')}</span><span>−${fmt(bonusNow())}</span></div><div class="total"><span>${t('shb.topay')}</span><span>${fmt(net() - bonusNow())}</span></div>` : ''}
    ${ME && ME.customer && !ME.canSpendOnline && ME.customer.bonus > 0 ? `<div class="clubnote">${t('shb.verify', { n: ME.customer.bonus })}</div>` : ''}
    <div class="clubnote">${t('sh.club', { n: Math.floor((net() - bonusNow()) * ((CONFIG.club && CONFIG.club.shopCashbackPercent) ?? 3) / 100), p: (CONFIG.club && CONFIG.club.shopCashbackPercent) ?? 3 })} <a href="/?stay=1#club">${t('sh.clubjoin')}</a></div>
    <form class="form" id="orderForm" novalidate>
      <label>${t('cart.name')}<input name="name" autocomplete="name" maxlength="60" value="${esc(form.name)}" required></label>
      <label>${t('cart.phone')}<input name="phone" type="tel" autocomplete="tel" placeholder="+7 7__ ___ __ __" value="${esc(form.phone)}" required></label>
      <div class="choice">
        <label class="radio"><input type="radio" name="delivery" value="pickup" ${form.delivery !== 'delivery' ? 'checked' : ''}><span>${t('sh.pickup')}<small>${t('sh.pickupSub')}</small></span></label>
        <label class="radio"><input type="radio" name="delivery" value="delivery" ${form.delivery === 'delivery' ? 'checked' : ''}><span>${t('sh.delivery')}<small>${t('sh.deliverySub')}</small></span></label>
      </div>
      <label ${form.delivery === 'delivery' ? '' : 'hidden'} id="addrRow">${t('sh.address')}<input name="address" autocomplete="street-address" maxlength="200" value="${esc(form.address)}"></label>
      <label>${t('cart.comment')}<textarea name="comment" maxlength="300" placeholder="${esc(tp('sh.commentPh'))}">${esc(form.comment)}</textarea></label>
      <div class="choice">
        ${online ? `<label class="radio"><input type="radio" name="payment" value="online" ${form.payment === 'online' ? 'checked' : ''}><span>${t('cart.online')}<small>${t('pay.kaspiHint')}</small></span></label>` : ''}
        <label class="radio"><input type="radio" name="payment" value="cash" ${form.payment === 'cash' || (!online && form.payment !== 'reserve') ? 'checked' : ''}><span>${t('sh.onReceive')}<small>${t('sh.onReceiveSub')}</small></span></label>
        ${form.delivery !== 'delivery' ? `<label class="radio wide"><input type="radio" name="payment" value="reserve" ${form.payment === 'reserve' ? 'checked' : ''}><span>${t('sh.r.title')}<small>${t('sh.r.sub', { h: esc(INFO().hours || '') })}</small></span></label>` : ''}
      </div>
      <label class="consent"><input type="checkbox" name="agree" ${form.agree ? 'checked' : ''}><span>${t('sh.consent')}</span></label>
      <div class="err" id="err"></div>
      <button class="btn" id="submit" type="submit">${t('cart.submit', { sum: fmt(net() - bonusNow()) })}</button>
      <p class="note">${t('sh.reserve')}</p>
    </form>`;
}
$('#cartBody').onclick = e => {
  const b = e.target.closest('[data-d]'); if (!b) return;
  const l = cart[+b.dataset.i]; l.qty += +b.dataset.d;
  if (l.qty > (l.stock || 10)) { l.qty = l.stock; toast(t('sh.left', { n: l.stock })); }
  if (l.qty < 1) cart.splice(+b.dataset.i, 1);
  saveCart(); renderCart();
};
$('#cartBody').oninput = $('#cartBody').onchange = e => {
  if (e.target.id === 'useBonus') { form.useBonus = e.target.checked; store.set('sh_form', form); renderCart(); return; }
  const f = e.target.form; if (!f) return;
  form = { name: f.name.value, phone: f.phone.value, delivery: f.delivery.value, address: f.address.value, comment: f.comment.value, payment: f.payment ? f.payment.value : 'cash', agree: f.agree.checked, useBonus: !!form.useBonus };
  if (form.delivery === 'delivery' && form.payment === 'reserve') form.payment = 'cash';
  store.set('sh_form', form);
  if (e.target.name === 'delivery' || e.target.name === 'payment') { renderCart(); return; }
  $('#addrRow').hidden = form.delivery !== 'delivery';
};
$('#cartBody').onsubmit = async e => {
  e.preventDefault();
  const err = $('#err'), btn = $('#submit'), label = btn.textContent;
  if (!form.agree) return (err.textContent = tp('sh.needConsent'));
  btn.disabled = true; btn.textContent = tp('cart.sending'); err.textContent = '';
  try {
    const r = await DS.api('/api/shop/orders', { ...form, useBonus: bonusNow() > 0, consent: true, items: cart.map(l => ({ variantId: l.variantId, qty: l.qty })) });
    const mine = store.get('sh_orders', []); mine.unshift({ token: r.token, at: Date.now() }); store.set('sh_orders', mine.slice(0, 10));
    cart = []; saveCart();
    location.href = r.payUrl || '/shop-order.html?t=' + r.token;
  } catch (ex) { err.textContent = ex.message; btn.disabled = false; btn.textContent = label; refreshStock(); }
};
$('#cartBtn').onclick = openCart;
$('#closeCart').onclick = closeAll;
$('#overlay').onclick = closeAll;
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAll(); });

let toastT;
function toast(msg) { const el = $('#toast'); el.textContent = msg; el.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('on'), 2200); }

// цены в корзине берём свежие из каталога; товар, снятый с продажи, убираем
function refreshStock() {
  const byId = new Map(CAT.products.map(p => [p.id, p]));
  cart = cart.filter(l => byId.has(l.productId));
  cart.forEach(l => { l.price = byId.get(l.productId).price; });
  saveCart();
}

(async function init() {
  saveCart();
  try { [CAT, CONFIG, ME] = await Promise.all([DS.api('/api/shop/catalog'), DS.api('/api/config').catch(() => CONFIG), DS.api('/api/me').catch(() => null)]); LOY = await DS.api('/api/shop/loyalty').catch(() => null); }
  catch (e) { $('#grid').innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
  const h = location.hash;
  if (h.startsWith('#cat=') && CAT.categories.some(c => c.id === h.slice(5))) current = h.slice(5);
  const I = INFO(), wa = waLink(tp('sh.wa.hello'));
  $('#inforow').innerHTML = `<span>${ic('clock')} ${esc(I.hours || '')}</span><span>${ic('map-pin')} ${t('sh.city')}</span>${I.deliveryKz ? `<span>${ic('truck')} ${t('sh.kz')}</span>` : ''}${wa ? `<a href="${esc(wa)}" target="_blank" rel="noopener">${ic('message-circle')} WhatsApp</a>` : ''}`;
  refreshStock(); renderCats(); renderFilters(); renderGrid();
  if (h.startsWith('#p=')) openProduct(+h.slice(3));
  if (new URLSearchParams(location.search).get('cart') === '1') openCart();
})();
