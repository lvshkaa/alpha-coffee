// Кабинет: раздел «Шоурум». Заказы с сайта, товары и фото, склад (приход, списание, возврат, инвентаризация),
// продажа в зале, импорт из 1С и выгрузка для бухгалтера. Общие помощники ($, A, esc, fmt, num, dt, t, tp) из admin.js.
(function () {
  // экран продавца (seller.html) подключает этот же файл: заказы и продажа в зале через свой API, без сумм за период
  const SELLER = !!window.SHOP_SELLER;
  const API = SELLER ? '/api/staff/shop' : '/api/admin/shop';
  const J = async (url, opt = {}) => {
    const r = await A(url, opt);
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { logout(); throw new Error(''); }
    if (!r.ok) throw new Error(j.error || 'Error');
    return j;
  };
  const post = (url, body, method = 'POST') => J(url, { method, body: JSON.stringify(body) });
  const safeHex = h => (/^#[0-9a-f]{6}$/i.test(h || '') ? h : '#efe6d8');
  const photoUrl = id => '/api/shop/photos/' + id;
  const vname = v => [v.color, v.size].filter(Boolean).join(' · ') || '—';
  const REASON = r => tp('sa.r.' + r);
  let DATA = null, pollT = null;

  async function loadData() {
    // проценты клуба для подсказок в чеке (публичные настройки сайта)
    if (!window.CFG) window.CFG = await fetch('/api/config').then(r => r.json()).catch(() => ({}));
    DATA = await J(API + '/products'); return DATA;
  }
  const catName = id => DATA?.categories.find(c => c.id === id)?.name || id;

  // ================= заказы с сайта =================
  const NEXT = { new: 'packing', packing: 'ready', ready: 'done' };
  async function orders() {
    clearTimeout(pollT);
    const el = $('#view-sorders');
    const [act, recent] = await Promise.all([J(API + '/orders?filter=active'), SELLER ? [] : J(API + '/orders')]);
    if (window.onShopOrders) window.onShopOrders(act);
    const cnt = act.filter(o => o.status === 'new').length;
    $('#sordersCnt').hidden = !cnt; $('#sordersCnt').textContent = cnt;
    const nextLabel = o => o.status === 'new' ? t('sa.o.pack') : o.status === 'packing' ? (o.delivery === 'delivery' ? t('sa.o.sent') : t('sa.o.ready')) : (o.delivery === 'delivery' ? t('sa.o.delivered') : t('sa.o.done'));
    el.innerHTML = `<h2 style="font-family:var(--serif);font-size:1.5rem;margin-bottom:6px">${t('sa.o.active')}</h2>${SELLER ? '' : `<p class="empty" style="margin-bottom:14px">${t('sa.o.sellerHint')}</p>`}
      ${act.length ? `<div class="sorders">${act.map(o => `<div class="sorder ${o.status}">
        <div class="hd"><b>№${o.number}</b><small>${dt(o.createdAt)} · ${t('sa.st.' + o.status)}</small></div>
        <div class="who">${esc(o.name)} · <a href="tel:${esc(o.phone)}">${esc(o.phone)}</a></div>
        <div class="who">${o.delivery === 'delivery' ? ic('truck') + ' ' + esc(o.address) : ic('map-pin') + ' ' + t('sa.o.pickup')}</div>
        <ul>${o.items.map(i => `<li>${i.qty} × ${esc(i.name)} <small>${esc(vname(i))}</small></li>`).join('')}</ul>
        ${o.comment ? `<div class="note">${ic('message-circle')} ${esc(o.comment)}</div>` : ''}
        <div class="${o.paid ? 'paid' : 'unpaid'}">${o.paid ? ic('check') + ' ' + t('sa.o.paid') : o.status === 'awaiting_payment' ? t('sa.o.waitpay') : o.payment === 'reserve' ? t('sa.o.reserve', { d: dt(o.reserveUntil) }) : t('sa.o.cash', { sum: fmt(o.total) })} · ${fmt(o.total)}</div>
        <div class="acts">${NEXT[o.status] ? `<button class="btn" data-st="${NEXT[o.status]}" data-tk="${o.token}">${nextLabel(o)}</button>` : ''}<button class="btn danger sm" data-st="cancelled" data-tk="${o.token}">${t('sa.o.cancel')}</button></div>
      </div>`).join('')}</div>` : `<p class="empty">${t('sa.o.none')}</p>`}
      ${SELLER ? '' : `<div class="card" style="margin-top:18px"><h2>${t('sa.o.recent')}</h2><div class="tw"><table class="t"><thead><tr><th>№</th><th>${t('sa.o.when')}</th><th>${t('sa.o.channel')}</th><th>${t('sa.o.status')}</th><th>${t('sa.o.pay')}</th><th>${t('sa.o.sum')}</th></tr></thead><tbody>
      ${recent.map(o => `<tr><td>${o.number}</td><td>${dt(o.createdAt)}</td><td>${o.channel === 'store' ? t('sa.ch.store') : t('sa.ch.online')}</td><td>${t('sa.st.' + o.status)}</td><td>${t('sa.pay.' + o.payment)}${o.paid ? ' ' + ic('check') : ''}</td><td>${fmt(o.total)}</td></tr>`).join('') || `<tr><td colspan="6" class="empty">${t('sa.o.none')}</td></tr>`}
      </tbody></table></div></div>`}`;
    el.insertAdjacentHTML('beforeend', await waitBlock().catch(() => ''));
    el.onclick = async e => {
      const wdone = e.target.closest('[data-wdone]'); if (wdone) { await post(API + '/waitlist/' + wdone.dataset.wdone, {}); return orders(); }
      const b = e.target.closest('[data-st]'); if (!b) return;
      if (b.dataset.st === 'cancelled' && !(await ask(tp('sa.o.cancelQ'), { ok: tp('dlg.cancelOrder'), cancel: tp('dlg.keep'), danger: true }))) return;
      b.disabled = true;
      try { await post(API + '/orders/' + b.dataset.tk, { status: b.dataset.st }, 'PATCH'); } catch (ex) { say(ex.message); }
      orders();
    };
    pollT = setTimeout(() => { if (view === 'sorders') orders(); }, 15000);
  }

  // ================= товары =================
  let editing = null; // null | 'new' | id товара
  function colorRow(c = { name: '', hex: '#1f1a1a' }) {
    return `<span class="crow"><input type="color" value="${safeHex(c.hex)}" aria-label="${esc(tp('sh.color'))}"><input type="text" maxlength="30" placeholder="${esc(tp('sa.p.colorName'))}" value="${esc(c.name)}"><button type="button" data-delcolor aria-label="×">×</button></span>`;
  }
  function productForm(p) {
    const isNew = !p;
    p = p || { category: DATA.categories[0]?.id, name: '', name_kk: '', name_en: '', description: '', description_kk: '', description_en: '', price: '', oldPrice: '', origin: 'it', isNew: true };
    return `<form class="card" id="pform" style="margin-bottom:16px">
      <h2>${isNew ? t('sa.p.new') : t('sa.p.edit')}</h2>
      <div class="fgrid">
        <label>${t('sa.p.cat')}<select name="category">${DATA.categories.map(c => `<option value="${esc(c.id)}" ${c.id === p.category ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
        <label>${t('sa.p.price')}<input name="price" type="number" min="1" inputmode="numeric" value="${p.price}" required></label>
        <label>${t('sa.p.old')}<input name="oldPrice" type="number" min="1" inputmode="numeric" value="${p.oldPrice ?? ''}"></label>
        <label>${t('sa.p.origin')}<select name="origin">${['it', 'tr', 'kz', 'other'].map(o => `<option value="${o}" ${o === (p.origin || 'other') ? 'selected' : ''}>${o === 'other' ? '—' : tp('sh.origin.' + o)}</option>`).join('')}</select></label>
        <label class="w2" style="align-self:end"><span><input type="checkbox" name="isNew" ${p.isNew ? 'checked' : ''}> ${t('sa.p.isNew')}</span></label>
        <label class="w3">${t('sa.p.name')}<input name="name" maxlength="80" value="${esc(p.name)}" required></label>
        <label>${t('sa.p.name')} (KZ)<input name="name_kk" maxlength="80" value="${esc(p.name_kk)}"></label>
        <label class="w2">${t('sa.p.name')} (EN)<input name="name_en" maxlength="80" value="${esc(p.name_en)}"></label>
        <label class="w3">${t('sa.p.desc')}<textarea name="description" maxlength="1500">${esc(p.description)}</textarea></label>
        <label>${t('sa.p.desc')} (KZ)<textarea name="description_kk" maxlength="1500">${esc(p.description_kk)}</textarea></label>
        <label class="w2">${t('sa.p.desc')} (EN)<textarea name="description_en" maxlength="1500">${esc(p.description_en)}</textarea></label>
        ${isNew ? `<label class="w3">${t('sa.p.sizes')}<input name="sizes" placeholder="S, M, L, XL" value="S, M, L"></label>
        <div class="w3"><div style="font-size:.78rem;font-weight:700;color:var(--brown);margin-bottom:5px">${t('sa.p.colors')}</div><div class="colors" id="colors">${colorRow()}<button type="button" class="btn sec sm" id="addColor">${ic('plus')} ${t('sa.p.addColor')}</button></div></div>` : ''}
      </div>
      <p class="err" id="perr"></p>
      <div class="acts"><button class="btn" type="submit">${ic('check')} ${t('sa.save')}</button><button class="btn sec" type="button" id="pcancel">${t('sa.cancel')}</button>
        ${isNew ? '' : `<label class="btn sec sm" style="margin-left:auto"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}> ${t('sa.p.onsale')}</label>`}</div>
    </form>`;
  }
  function catForm() {
    return `<form class="card" id="cform" style="margin-bottom:16px"><h2>${t('sa.c.new')}</h2>
      <div class="fgrid"><label>${t('sa.c.name')}<input name="name" maxlength="40" required></label><label>${t('sa.c.name')} (KZ)<input name="name_kk" maxlength="40"></label><label>${t('sa.c.name')} (EN)<input name="name_en" maxlength="40"></label>
      <label>${t('sa.c.icon')}<select name="icon">${['blazer', 'coat', 'pants', 'longsleeve', 'dress', 'bag', 'cap', 'tee', 'hoodie', 'jacket'].map(i => `<option value="${i}">${tp('sa.icon.' + i)}</option>`).join('')}</select></label></div>
      <p class="err" id="cerr"></p><div class="acts"><button class="btn" type="submit">${ic('check')} ${t('sa.save')}</button><button class="btn sec" type="button" id="ccancel">${t('sa.cancel')}</button></div></form>`;
  }
  let addingCat = false, filterCat = '', q = '';
  async function products() {
    await loadData();
    const el = $('#view-sprod');
    const list = DATA.products.filter(p => (!filterCat || p.category === filterCat) && (!q || p.name.toLowerCase().includes(q.toLowerCase())));
    el.innerHTML = `
      ${editing === 'new' ? productForm(null) : `<button class="addbig" id="addProd">${ic('plus')} ${t('sa.p.add')}</button>`}
      ${addingCat ? catForm() : ''}
      <div class="card">
        <div class="bar"><h2>${t('sa.tab.prod')} · ${DATA.products.length}</h2>
          <input type="search" id="pq" placeholder="${esc(tp('sa.search'))}" value="${esc(q)}">
          <select id="pcat"><option value="">${tp('sh.all')}</option>${DATA.categories.map(c => `<option value="${esc(c.id)}" ${c.id === filterCat ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
          ${addingCat ? '' : `<button class="btn sec sm" id="addCat">${ic('plus')} ${t('sa.c.add')}</button>`}</div>
        ${list.map(p => editing === p.id ? productForm(p) : `<div class="prod ${p.active ? '' : 'off'}" data-pid="${p.id}">
          <div class="th">${p.photos.length ? `<img src="${photoUrl(p.photos[0])}" alt="">` : t('sa.p.nophoto')}</div>
          <div>
            <h3>${esc(p.name)} ${p.isNew ? '<span class="badge on">New</span>' : ''}${p.active ? '' : `<span class="badge hid">${t('sa.p.hidden')}</span>`}</h3>
            <div class="meta">${esc(catName(p.category))}${p.origin && p.origin !== 'other' ? ' · ' + tp('sh.origin.' + p.origin) : ''} · ${fmt(p.price)}${p.oldPrice ? ` <s>${fmt(p.oldPrice)}</s>` : ''} · ${t('sa.p.instock', { n: p.variants.reduce((s, v) => s + v.stock, 0) })}</div>
            <div class="chips">${p.variants.map(v => `<span class="chip ${v.stock <= 1 ? 'low' : ''}">${v.hex ? `<i style="background:${safeHex(v.hex)}"></i>` : ''}${esc(vname(v))}: ${v.stock}</span>`).join('')}</div>
            <div class="photos">${p.photos.map((ph, i) => `<div class="ph ${i === 0 ? 'first' : ''}"><img src="${photoUrl(ph)}" alt=""><button type="button" data-delph="${ph}" title="${esc(tp('sa.p.delPhoto'))}">×</button>${i ? `<button type="button" class="main" data-mainph="${ph}" title="${esc(tp('sa.p.mainPhoto'))}">★</button>` : ''}</div>`).join('')}
              <label class="up">${ic('plus')}<br>${t('sa.p.photo')}<input type="file" accept="image/jpeg,image/png,image/webp" multiple data-upload="${p.id}"></label></div>
            <div class="acts"><button class="btn sec sm" data-edit="${p.id}">${t('sa.p.editBtn')}</button><button class="btn sec sm" data-addvar="${p.id}">${ic('plus')} ${t('sa.p.addVar')}</button></div>
            <form class="op" data-varform="${p.id}" hidden style="margin-top:8px"><input name="color" class="n" maxlength="30" placeholder="${esc(tp('sa.p.colorName'))}"><input type="color" name="hex" value="#1f1a1a"><input name="size" class="q" maxlength="12" placeholder="${esc(tp('sh.size'))}"><button class="btn sm">${t('sa.save')}</button><span class="err"></span></form>
          </div></div>`).join('') || `<p class="empty">${t('sh.none')}</p>`}
      </div>`;
    bindProducts(el);
  }
  function bindProducts(el) {
    $('#pq').oninput = e => { q = e.target.value; clearTimeout(bindProducts.t); bindProducts.t = setTimeout(() => products().then(() => { const i = $('#pq'); i.focus(); i.setSelectionRange(q.length, q.length); }), 250); };
    $('#pcat').onchange = e => { filterCat = e.target.value; products(); };
    el.onclick = async e => {
      const b = e.target;
      if (b.closest('#addProd')) { editing = 'new'; return products(); }
      if (b.closest('#addCat')) { addingCat = true; return products(); }
      if (b.closest('#pcancel')) { editing = null; return products(); }
      if (b.closest('#ccancel')) { addingCat = false; return products(); }
      if (b.closest('#addColor')) { b.closest('#addColor').insertAdjacentHTML('beforebegin', colorRow({ name: '', hex: '#efe6d8' })); return; }
      if (b.closest('[data-delcolor]')) { b.closest('.crow').remove(); return; }
      const ed = b.closest('[data-edit]'); if (ed) { editing = +ed.dataset.edit; return products(); }
      const av = b.closest('[data-addvar]'); if (av) { const f = el.querySelector(`[data-varform="${av.dataset.addvar}"]`); f.hidden = !f.hidden; return; }
      const dp = b.closest('[data-delph]'); if (dp) { if (!(await ask(tp('sa.p.delPhotoQ'), { ok: tp('dlg.delete'), danger: true }))) return; await J('/api/admin/shop/photos/' + dp.dataset.delph, { method: 'DELETE' }); return products(); }
      const mp = b.closest('[data-mainph]'); if (mp) { await post('/api/admin/shop/photos/' + mp.dataset.mainph + '/first', {}); return products(); }
    };
    el.onchange = async e => {
      const up = e.target.closest('[data-upload]'); if (!up) return;
      const label = up.closest('label'); label.style.opacity = .5;
      try { for (const file of [...up.files].slice(0, 8)) await post(`/api/admin/shop/products/${up.dataset.upload}/photos`, await shrink(file)); }
      catch (ex) { say(ex.message); }
      products();
    };
    el.onsubmit = async e => {
      e.preventDefault();
      const f = e.target;
      if (f.id === 'cform') {
        try { await post('/api/admin/shop/categories', { name: f.name.value, name_kk: f.name_kk.value, name_en: f.name_en.value, icon: f.icon.value }); addingCat = false; products(); }
        catch (ex) { $('#cerr').textContent = ex.message; }
        return;
      }
      if (f.dataset.varform) {
        try { await post(`/api/admin/shop/products/${f.dataset.varform}/variants`, { color: f.color.value, hex: f.hex.value, size: f.size.value }); products(); }
        catch (ex) { f.querySelector('.err').textContent = ex.message; }
        return;
      }
      if (f.id !== 'pform') return;
      const body = { category: f.category.value, name: f.name.value, name_kk: f.name_kk.value, name_en: f.name_en.value, description: f.description.value,
        description_kk: f.description_kk.value, description_en: f.description_en.value, price: +f.price.value, oldPrice: f.oldPrice.value ? +f.oldPrice.value : null, origin: f.origin.value, isNew: f.isNew.checked };
      try {
        if (editing === 'new') {
          const sizes = f.sizes.value.split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
          const colors = [...f.querySelectorAll('.crow')].map(r => ({ name: r.querySelector('input[type=text]').value.trim(), hex: r.querySelector('input[type=color]').value })).filter(c => c.name);
          const cs = colors.length ? colors : [{ name: '', hex: '' }], ss = sizes.length ? sizes : [''];
          body.variants = cs.flatMap(c => ss.map(s => ({ size: s, color: c.name, hex: c.hex })));
          await post('/api/admin/shop/products', body);
        } else {
          body.active = f.active.checked;
          await post('/api/admin/shop/products/' + editing, body, 'PATCH');
        }
        editing = null; products();
      } catch (ex) { $('#perr').textContent = ex.message; }
    };
  }
  // фото уменьшаем в браузере до 1400 px по длинной стороне (JPEG): быстрее грузится у гостей и влезает в лимит
  function shrink(file) {
    return new Promise((resolve, reject) => {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        const k = Math.min(1, 1400 / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve({ mime: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.85).split(',')[1] });
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(tp('sa.p.badPhoto'))); };
      img.src = url;
    });
  }

  // ================= склад =================
  // фильтры запоминаются на время работы с кабинетом; таблица перерисовывается без новой загрузки данных
  const SF0 = { q: '', cat: '', size: '', color: '', st: 'all', sort: 'name' };
  let SF = (() => { try { return { ...SF0, ...JSON.parse(sessionStorage.getItem('sh_stock_filt') || '{}') }; } catch { return { ...SF0 }; } })();
  const saveSF = () => { try { sessionStorage.setItem('sh_stock_filt', JSON.stringify(SF)); } catch { /* приватный режим */ } };
  const SIZE_ORDER = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', 'ONE SIZE'];
  const sizeKey = x => { const i = SIZE_ORDER.indexOf(String(x).toUpperCase()); return i >= 0 ? i : 100 + (parseFloat(x) || 0); };
  let stockMoves = [];
  // цвета вещей раздела (или всего магазина), включая закончившиеся: на них тоже оформляют приход
  function colorsIn(cat) {
    const m = new Map();
    for (const p of DATA.products) if (!cat || p.category === cat) for (const v of p.variants) if (v.color) m.set(v.color, (m.get(v.color) || 0) + v.stock);
    return [...m].map(([color, units]) => ({ color, units })).sort((x, y) => x.color.localeCompare(y.color, 'ru'));
  }
  const colorOptions = () => `<option value="">${t('skf.allcolors')}</option>` + colorsIn(SF.cat).map(c => `<option value="${esc(c.color)}" ${SF.color === c.color ? 'selected' : ''}>${esc(c.color)} (${c.units})</option>`).join('');
  async function stock() {
    await loadData();
    stockMoves = await J('/api/admin/shop/moves?days=30');
    const el = $('#view-sstock');
    const all = DATA.products.flatMap(p => p.variants.map(v => ({ p, v })));
    const total = all.reduce((s, r) => s + r.v.stock, 0), value = all.reduce((s, r) => s + r.v.stock * r.p.price, 0);
    const low = all.filter(r => r.v.stock <= 1).length;
    const sizes = [...new Set(all.map(r => r.v.size).filter(Boolean))].sort((x, y) => sizeKey(x) - sizeKey(y));
    const cats = DATA.categories.filter(c => DATA.products.some(p => p.category === c.id));
    el.innerHTML = `<div class="kpis" style="margin-bottom:16px">
        <div class="kpi"><span>${t('sa.s.units')}</span><b>${num(total)}</b><small>${t('sa.s.units.s')}</small></div>
        <div class="kpi"><span>${t('sa.s.value')}</span><b>${fmt(value)}</b><small>${t('sa.s.value.s')}</small></div>
        <button type="button" class="kpi kpibtn" id="kpiLow"><span>${t('sa.s.low')}</span><b>${low}</b><small>${t('sa.s.low.s')} · ${t('skf.show')}</small></button></div>
      <div class="card"><div class="bar"><h2>${t('sa.s.title')}</h2><input type="search" id="sq" placeholder="${esc(tp('skf.q'))}" value="${esc(SF.q)}" autocomplete="off"></div>
        <div class="sfilters">
          <label>${t('skf.cat')}<select id="sfCat"><option value="">${t('skf.allcats')}</option>${cats.map(c => `<option value="${esc(c.id)}" ${SF.cat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
          <label>${t('skf.color')}<select id="sfColor">${colorOptions()}</select></label>
          <label>${t('skf.sort')}<select id="sfSort">${['name', 'left', 'sold', 'price'].map(k => `<option value="${k}" ${SF.sort === k ? 'selected' : ''}>${t('skf.sort.' + k)}</option>`).join('')}</select></label>
        </div>
        <div class="sfrow"><span class="sflbl">${t('skf.size')}</span><div class="chips" id="sfSizes"><button type="button" data-size="" class="${!SF.size ? 'on' : ''}">${t('skf.all')}</button>${sizes.map(z => `<button type="button" data-size="${esc(z)}" class="${SF.size === z ? 'on' : ''}">${esc(z)}</button>`).join('')}</div></div>
        <div class="sfrow"><span class="sflbl">${t('skf.st')}</span><div class="chips" id="sfSt">${['all', 'low', 'out', 'stale'].map(k => `<button type="button" data-st="${k}" class="${SF.st === k ? 'on' : ''}">${t('skf.st.' + k)}</button>`).join('')}</div></div>
        <div class="sfsum" id="sfSum"></div>
        <div class="tw"><table class="t"><thead><tr><th>${t('sa.p.name')}</th><th>${t('sa.s.var')}</th><th>${t('sa.s.left')}</th><th>${t('sa.s.sold30')}</th><th>${t('sa.s.op')}</th></tr></thead><tbody id="stockBody"></tbody></table></div>
        <p class="empty" style="margin-top:8px">${t('sa.s.hint')}</p></div>
      <div class="card" style="margin-top:16px"><h2>${t('sa.s.moves')}</h2><div class="tw"><table class="t"><thead><tr><th>${t('sa.o.when')}</th><th>${t('sa.p.name')}</th><th>${t('sa.s.var')}</th><th>${t('sa.s.op')}</th><th>±</th><th>${t('sa.s.note')}</th></tr></thead><tbody>
        ${stockMoves.map(m => `<tr><td>${dt(m.at)}</td><td>${esc(m.name)}</td><td>${esc(vname(m))}</td><td>${REASON(m.reason)}</td><td class="r-${m.reason}">${m.delta > 0 ? '+' : ''}${m.delta}</td><td>${esc(m.note || m.actor)}</td></tr>`).join('') || `<tr><td colspan="6" class="empty">${t('sa.s.nomoves')}</td></tr>`}
        </tbody></table></div></div>`;
    const set = patch => { Object.assign(SF, patch); saveSF(); stock.render(); };
    $('#sq').oninput = e => { SF.q = e.target.value; saveSF(); clearTimeout(stock.t); stock.t = setTimeout(stock.render, 150); };
    // смена раздела: список цветов пересобирается; если выбранного цвета в разделе нет, фильтр по цвету снимается
    $('#sfCat').onchange = e => { SF.cat = e.target.value; if (SF.color && !colorsIn(SF.cat).some(c => c.color === SF.color)) SF.color = ''; $('#sfColor').innerHTML = colorOptions(); set({}); };
    $('#sfColor').onchange = e => set({ color: e.target.value });
    $('#sfSort').onchange = e => set({ sort: e.target.value });
    $('#sfSizes').onclick = e => { const b = e.target.closest('[data-size]'); if (b) set({ size: SF.size === b.dataset.size ? '' : b.dataset.size }); };
    $('#sfSt').onclick = e => { const b = e.target.closest('[data-st]'); if (b) set({ st: b.dataset.st }); };
    $('#kpiLow').onclick = () => set({ st: 'low' });
    el.onclick = e => { if (e.target.closest('#sfReset')) { SF = { ...SF0 }; saveSF(); stock(); } };
    el.onsubmit = async e => {
      e.preventDefault();
      const fm = e.target.closest('[data-vid]'); if (!fm) return;
      try { await post('/api/admin/shop/stock', { variantId: +fm.dataset.vid, reason: fm.reason.value, qty: +fm.qty.value, note: fm.note.value }); stock(); }
      catch (ex) { say(ex.message); }
    };
    stock.render();
  }
  // таблица по текущим фильтрам; поиск понимает название, цвет и размер («бежевый M», «платье 42»)
  stock.render = () => {
    const words = SF.q.toLowerCase().split(/\s+/).filter(Boolean);
    const all = DATA.products.flatMap(p => p.variants.map(v => ({ p, v })));
    const rows = all.filter(({ p, v }) => {
      const text = [p.name, v.color, v.size].join(' ').toLowerCase();
      if (words.some(w => !text.includes(w))) return false;
      if (SF.cat && p.category !== SF.cat) return false;
      if (SF.size && v.size !== SF.size) return false;
      if (SF.color && v.color !== SF.color) return false;
      if (SF.st === 'low' && v.stock > 1) return false;
      if (SF.st === 'out' && v.stock !== 0) return false;
      if (SF.st === 'stale' && !(v.stock > 0 && v.sold30 === 0)) return false;
      return true;
    });
    const by = { name: (x, y) => x.p.name.localeCompare(y.p.name, 'ru') || sizeKey(x.v.size) - sizeKey(y.v.size), left: (x, y) => x.v.stock - y.v.stock, sold: (x, y) => y.v.sold30 - x.v.sold30, price: (x, y) => y.p.price - x.p.price };
    rows.sort(by[SF.sort] || by.name);
    const active = JSON.stringify(SF) !== JSON.stringify(SF0);
    const sum = $('#sfSum'), body = $('#stockBody');
    if (!sum || !body) return;
    sum.innerHTML = `<span>${t('skf.found', { n: rows.length, m: all.length, u: rows.reduce((a, r) => a + r.v.stock, 0) })}</span>${active ? `<button type="button" class="btn sec sm" id="sfReset">${t('skf.reset')}</button>` : ''}`;
    body.innerHTML = rows.map(({ p, v }) => `<tr class="stockrow ${v.stock <= 1 ? 'low' : ''}"><td>${esc(p.name)}<small class="cat">${esc(catName(p.category))}</small></td><td>${esc(vname(v))}</td><td class="st"><b>${v.stock}</b></td><td>${v.sold30}</td>
      <td><form class="op" data-vid="${v.id}"><select name="reason">${['receive', 'writeoff', 'return', 'count'].map(r => `<option value="${r}">${REASON(r)}</option>`).join('')}</select><input class="q" name="qty" type="number" min="0" inputmode="numeric" placeholder="${esc(tp('sa.s.qty'))}" required><input class="n" name="note" maxlength="120" placeholder="${esc(tp('sa.s.note'))}"><button class="btn sm">${t('sa.s.apply')}</button></form></td></tr>`).join('')
      || `<tr><td colspan="5" class="empty">${t(active ? 'skf.nothing' : 'sa.s.none')}</td></tr>`;
  };

  // ================= продажа в зале =================
  let cart = [], pay = 'card', saleQ = '', lastSale = null, saleName = '', salePhone = '';
  // клуб в чеке: найденная участница, код (QR или номер) и сколько бонусов списать
  let clubM = null, clubCode = '', useBon = 0;
  // скидки шоурума (пороги из кабинета): постоянная по сумме покупок клиентки и за крупный чек, берётся большая
  let LOY = null;
  async function sale() {
    await loadData();
    if (!LOY) LOY = await fetch('/api/shop/loyalty').then(r => r.json()).catch(() => null);
    const el = $('#view-ssale');
    const prods = DATA.products.filter(p => p.active && (!saleQ || p.name.toLowerCase().includes(saleQ.toLowerCase())));
    const gross = cart.reduce((s, l) => s + l.unit * l.qty, 0);
    // так же считает сервер: сначала скидка, потом бонусы (до 30% суммы со скидкой), кэшбэк с того, что платят деньгами
    const loyPct = clubM && clubM.loyal ? clubM.loyal.pct : 0, chk = LOY && LOY.check && LOY.check.pct > 0 ? LOY.check : null;
    const chkPct = chk && gross >= chk.from ? chk.pct : 0, dPct = Math.max(loyPct, chkPct), disc = Math.floor(gross * dPct / 100);
    const total = gross - disc;
    const maxBon = clubM && clubM.byQr ? Math.max(0, Math.min(clubM.bonus, Math.floor(total * clubM.maxBonusPercent / 100))) : 0;
    useBon = Math.max(0, Math.min(useBon, maxBon));
    const toPay = total - useBon, cb = clubM ? Math.floor(toPay * clubM.cashbackPercent / 100) : 0;
    const cfg = window.CFG && window.CFG.club || {};
    el.innerHTML = `<div class="pos">
      <div class="card"><div class="bar"><h2>${t('sa.sale.pick')}</h2><input type="search" id="saleQ" placeholder="${esc(tp('sa.search'))}" value="${esc(saleQ)}"></div>
        <div class="pick">${prods.map(p => `<div class="pr"><b>${esc(p.name)} · ${fmt(p.price)}</b><div class="vs">${p.variants.map(v => `<button type="button" data-addv="${v.id}" ${v.stock > 0 ? '' : 'disabled'}>${esc(vname(v))} (${v.stock})</button>`).join('')}</div></div>`).join('') || `<p class="empty">${t('sh.none')}</p>`}</div></div>
      <div class="card receipt"><h2>${t('sa.sale.receipt')}</h2>
        ${cart.length ? cart.map((l, i) => `<div class="ln"><span>${esc(l.name)}<small>${esc(vname(l))}</small></span><input type="number" min="1" max="${l.stock}" value="${l.qty}" data-qty="${i}" aria-label="${esc(tp('sa.s.qty'))}"><input class="pr" type="number" min="0" max="${l.price}" value="${l.unit}" data-unit="${i}" aria-label="${esc(tp('sa.p.price'))}"><button type="button" data-del="${i}" aria-label="×">×</button></div>`).join('') : `<p class="empty">${t('sa.sale.empty')}</p>`}
        <div class="clubbox"><span class="flabel">${t('sa.club.label')}</span>
          ${clubM ? `<div class="clubm"><div><b>${esc(clubM.name || t('sa.club.noname'))}</b> <span>${esc(clubM.phone)}</span>
              <small>${t('sa.club.bal', { n: clubM.bonus })}${clubM.cardAt ? ' · ' + t('sa.club.since', { d: new Date(clubM.cardAt).toLocaleDateString() }) : ''} · ${clubM.byQr ? t('ct.byqr') : t('ct.byphone')}${clubM.verified ? ' · ' + t('cv.short') : ''}</small></div>
              <button type="button" class="btn sec" data-clubx>${t('sa.club.remove')}</button></div>
            ${clubM.loyal ? `<small class="loyline">${t(clubM.loyal.pct ? 'ld.spent' : 'ld.spent0', { s: fmt(clubM.loyal.spent), p: clubM.loyal.pct })}${clubM.loyal.next ? ' · ' + t('ld.next', { p: clubM.loyal.next.pct, s: fmt(clubM.loyal.next.left) }) : ''}</small>` : ''}
            ${clubM.byQr ? (maxBon > 0 ? `<label class="usebon">${t('sa.club.use', { n: maxBon })}<input type="number" id="useBon" min="0" max="${maxBon}" value="${useBon || ''}" placeholder="0"><button type="button" class="btn sec" data-bonmax>${t('sa.club.max')}</button></label>` : `<small class="empty">${t(cart.length ? 'sa.club.nobon' : 'sa.club.addfirst')}</small>`)
              : `<small class="empty">${t('sa.club.phoneonly')}</small>`}
            ${clubM.byQr && !clubM.verified ? `<div class="verbox"><small>${t('cv.hint')}</small><button type="button" class="btn sec sm" data-clubverify>${t('cv.btn')}</button></div>` : ''}`
          : `<div class="clubfind"><input id="clubCode" value="${esc(clubCode)}" placeholder="${esc(tp('ct.ph'))}" autocomplete="off"><button type="button" class="btn sec" data-clubfind>${t('ct.find')}</button></div>
            <small class="empty">${t('sa.club.hint', { p: cfg.shopCashbackPercent ?? 3, m: cfg.shopMaxBonusPercent ?? 30 })}</small>`}
          <p class="err" id="clubErr"></p></div>
        <div class="tot"><span>${t('cart.total')}</span><span>${fmt(gross)}</span></div>
        ${disc ? `<div class="subtot disc"><span>${t('ld.line', { p: dPct })} · ${dPct === loyPct ? t('ld.loyal') : t('ld.check', { s: fmt(chk.from) })}</span><span>−${fmt(disc)}</span></div>${useBon ? '' : `<div class="tot"><span>${t('sa.club.topay')}</span><span>${fmt(total)}</span></div>`}` : ''}
        ${chk && gross > 0 && gross < chk.from && chk.pct > loyPct ? `<small class="empty upsell">${t('ld.upsell', { s: fmt(chk.from - gross), p: chk.pct })}</small>` : ''}
        ${useBon ? `<div class="subtot"><span>${t('sa.club.minus')}</span><span>−${fmt(useBon)}</span></div><div class="tot"><span>${t('sa.club.topay')}</span><span>${fmt(toPay)}</span></div>` : ''}
        ${cb ? `<div class="subtot"><span>${t('sa.club.cb')}</span><span>+${cb}</span></div>` : ''}
        <div class="seg">${['card', 'kaspi', 'cash'].map(p => `<button type="button" data-pay="${p}" class="${pay === p ? 'on' : ''}">${t('sa.pay.' + p)}</button>`).join('')}</div>
        <div class="fgrid" style="grid-template-columns:1fr 1fr"><label>${t('cart.name')}<input id="saleName" maxlength="60" value="${esc(saleName)}" placeholder="${esc(tp('sa.sale.opt'))}"></label><label>${t('cart.phone')}<input id="salePhone" type="tel" value="${esc(salePhone)}" placeholder="${esc(tp('sa.sale.opt'))}"></label></div>
        <p class="err" id="saleErr"></p>
        <button class="btn" id="saleGo" style="width:100%;justify-content:center;margin-top:6px" ${cart.length ? '' : 'disabled'}>${ic('check')} ${t('sa.sale.go', { sum: fmt(toPay) })}</button>
        ${lastSale ? `<p class="okmsg" style="margin-top:10px">${t('sa.sale.done', { sum: fmt(lastSale.toPay ?? lastSale.total) })}${lastSale.discount ? ' ' + t('ld.done', { p: lastSale.discountPct, s: fmt(lastSale.discount) }) : ''}${lastSale.bonus !== null && lastSale.bonus !== undefined ? ' ' + t('sa.club.done', { b: lastSale.bonusUsed, cb: lastSale.cashback, left: lastSale.bonus }) : ''}</p>` : ''}
        <p class="empty" style="margin-top:10px">${t('sa.sale.hint')}</p></div></div>
      <div class="card" style="margin-top:16px" id="recentCard"><h2>${t('rt.title')}</h2><p class="empty">${t(SELLER ? 'rt.hint.seller' : 'rt.hint')}</p><div id="recentList"><p class="empty">…</p></div></div>
      ${SELLER || !LOY ? '' : loyCard()}`;
    loadRecent();
    if ($('#loyForm')) $('#loyForm').onsubmit = async e => {
      e.preventDefault();
      const f = e.target, rows = [...f.querySelectorAll('[data-tier]')].map(r => ({ from: +r.querySelector('[name=from]').value || 0, pct: +r.querySelector('[name=pct]').value || 0 }));
      try {
        LOY = { ...LOY, ...(await post(API + '/loyalty', { tiers: rows.filter(r => r.from > 0 && r.pct > 0), check: { from: +f.cfrom.value || 0, pct: +f.cpct.value || 0 } }, 'PUT')) };
        say(tp('ld.saved')); sale();
      } catch (ex) { $('#loyErr').textContent = ex.message; }
    };
    async function loadRecent() {
      let list = [];
      try { list = await J(API + '/sales/recent' + (SELLER ? '' : '?days=30')); } catch { return; }
      const box = $('#recentList'); if (!box) return;
      const REASONS = ['rt.r1', 'rt.r2', 'rt.r3', 'rt.r4'];
      box.innerHTML = list.length ? list.slice(0, SELLER ? 30 : 40).map(s => {
        const gone = s.status === 'cancelled';
        return `<div class="rsale ${gone ? 'gone' : ''}"><div><b>№${s.number} · ${dt(s.createdAt)}</b> · ${fmt(s.total)} · ${esc(tp('sa.pay.' + s.payment))}${s.member ? ' · ' + esc(tp('rt.member')) : ''}
          <small>${s.items.map(i => `${i.qty}× ${esc(i.name)} ${esc(vname(i))}`).join(', ')}</small>${gone ? `<small class="why">${esc(s.comment || tp('rt.returned'))}</small>` : ''}</div>
          ${gone ? `<span class="rtag">${t('rt.returned')}</span>` : `<button type="button" class="btn sec sm" data-rtopen="${s.token}">${t('rt.btn')}</button>`}
          <form class="rform" data-rtform="${s.token}" hidden><p>${t('rt.q', { n: s.number, sum: fmt(s.total) })}</p>
            <select name="reason">${REASONS.map(k => `<option value="${esc(tp(k))}">${esc(tp(k))}</option>`).join('')}</select>
            <div class="acts"><button class="btn sm">${t('rt.confirm')}</button><button type="button" class="btn sec sm" data-rtcancel>${t('pl.cancel')}</button></div>
            <small>${t('rt.money')}</small><p class="err" data-rterr></p></form></div>`;
      }).join('') : `<p class="empty">${t('rt.none')}</p>`;
      box.onclick = e => {
        const o = e.target.closest('[data-rtopen]'), c = e.target.closest('[data-rtcancel]');
        if (o) { box.querySelectorAll('[data-rtform]').forEach(f => f.hidden = f.dataset.rtform !== o.dataset.rtopen); }
        if (c) c.closest('form').hidden = true;
      };
      box.onsubmit = async e => {
        const f = e.target.closest('[data-rtform]'); if (!f) return;
        e.preventDefault();
        try { await post(API + '/sales/' + f.dataset.rtform + '/return', { reason: f.reason.value }); await say(tp('rt.done')); cart = []; sale(); }
        catch (ex) { f.querySelector('[data-rterr]').textContent = ex.message; }
      };
    }
    $('#saleName').oninput = e => { saleName = e.target.value; };
    $('#salePhone').oninput = e => { salePhone = e.target.value; };
    if ($('#clubCode')) {
      $('#clubCode').oninput = e => { clubCode = e.target.value; };
      // USB-сканер вводит текст QR и нажимает Enter
      $('#clubCode').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); findClub(); } };
    }
    if ($('#useBon')) $('#useBon').onchange = e => { useBon = Math.max(0, Math.min(maxBon, Math.round(+e.target.value || 0))); sale(); };
    $('#saleQ').oninput = e => { saleQ = e.target.value; clearTimeout(sale.t); sale.t = setTimeout(() => sale().then(() => { const i = $('#saleQ'); i.focus(); i.setSelectionRange(saleQ.length, saleQ.length); }), 250); };
    el.onclick = async e => {
      const a = e.target.closest('[data-addv]');
      if (a) {
        const vid = +a.dataset.addv, p = DATA.products.find(x => x.variants.some(v => v.id === vid)), v = p.variants.find(x => x.id === vid);
        const l = cart.find(x => x.variantId === vid);
        if (l) l.qty = Math.min(v.stock, l.qty + 1); else cart.push({ variantId: vid, name: p.name, color: v.color, size: v.size, qty: 1, unit: p.price, price: p.price, stock: v.stock });
        lastSale = null; return sale();
      }
      const d = e.target.closest('[data-del]'); if (d) { cart.splice(+d.dataset.del, 1); return sale(); }
      const pb = e.target.closest('[data-pay]'); if (pb) { pay = pb.dataset.pay; return sale(); }
      if (e.target.closest('[data-clubfind]')) return findClub();
      if (e.target.closest('[data-clubx]')) { clubM = null; clubCode = ''; useBon = 0; return sale(); }
      if (e.target.closest('[data-bonmax]')) { useBon = maxBon; return sale(); }
      if (e.target.closest('[data-clubverify]')) {
        if (!(await ask(tp('cv.q', { name: clubM.name || tp('sa.club.noname'), phone: clubM.phone }), { ok: tp('cv.btn') }))) return;
        try { clubM = await post(API + '/club/verify', { code: clubM.ref }); say(tp('cv.done')); sale(); } catch (ex) { $('#clubErr').textContent = ex.message; }
        return;
      }
      if (e.target.closest('#saleGo')) {
        const btn = $('#saleGo'); btn.disabled = true;
        try {
          const r = await post(API + '/sale', { payment: pay, name: saleName, phone: salePhone, club: clubM ? clubM.ref : undefined, useBonus: useBon || undefined,
            items: cart.map(l => ({ variantId: l.variantId, qty: l.qty, unit: l.unit })) });
          lastSale = r; cart = []; saleName = salePhone = clubCode = ''; clubM = null; useBon = 0; sale();
        } catch (ex) { $('#saleErr').textContent = ex.message; btn.disabled = false; }
      }
    };
    async function findClub() {
      const code = ($('#clubCode') || {}).value || clubCode;
      if (!code.trim()) return;
      try { clubM = await post(API + '/club', { code }); useBon = 0; lastSale = null; sale(); }
      catch (ex) { $('#clubErr').textContent = ex.message; }
    }
    el.onchange = e => {
      const qn = e.target.closest('[data-qty]'); if (qn) { const l = cart[+qn.dataset.qty]; l.qty = Math.max(1, Math.min(l.stock, +qn.value || 1)); return sale(); }
      const un = e.target.closest('[data-unit]'); if (un) { const l = cart[+un.dataset.unit]; l.unit = Math.max(0, Math.min(l.price, Math.round(+un.value || 0))); return sale(); }
    };
  }

  function loyCard() {
    const tiers = [...LOY.tiers]; while (tiers.length < 3) tiers.push({ from: '', pct: '' });
    return `<div class="card" style="margin-top:16px"><h2>${t('ld.t')}</h2><p class="empty">${t('ld.h')}</p>
      <form id="loyForm" class="loyform"><b>${t('ld.tiers')}</b>
        ${tiers.map((x, i) => `<div class="lrow" data-tier="${i}"><label>${t('ld.from')}<input name="from" type="number" min="0" step="1000" inputmode="numeric" value="${x.from}" placeholder="${[300000, 600000, 1000000][i] || ''}"></label><label>${t('ld.pct')}<input name="pct" type="number" min="0" max="50" inputmode="numeric" value="${x.pct}" placeholder="${[5, 10, 15][i] || ''}"></label></div>`).join('')}
        <b>${t('ld.chk')}</b>
        <div class="lrow"><label>${t('ld.from')}<input name="cfrom" type="number" min="0" step="1000" inputmode="numeric" value="${LOY.check.from}"></label><label>${t('ld.pct')}<input name="cpct" type="number" min="0" max="50" inputmode="numeric" value="${LOY.check.pct}"></label></div>
        <small class="empty">${t('ld.how')}</small>
        <p class="err" id="loyErr"></p><button class="btn">${t('ld.save')}</button></form></div>`;
  }

  // ================= импорт и выгрузка =================
  async function importView() {
    const el = $('#view-simport');
    el.innerHTML = `<div class="grid" style="margin-top:0">
      <div class="card"><h2>${t('sa.i.title')}</h2>
        <div class="hintbox"><ol class="steps"><li>${t('sa.i.s1')}</li><li>${t('sa.i.s2')}</li><li>${t('sa.i.s3')}</li></ol></div>
        <div class="tw" style="margin-top:12px"><table class="t sample"><thead><tr>${['cat', 'name', 'size', 'color', 'price', 'stock'].map(k => `<th>${t('sa.i.c.' + k)}</th>`).join('')}</tr></thead>
          <tbody><tr><td>Куртки</td><td>Бомбер</td><td>M</td><td>Хаки</td><td>35900</td><td>3</td></tr>
          <tr class="what">${['cat', 'name', 'size', 'color', 'price', 'stock'].map(k => `<td>${t('sa.i.d.' + k)}</td>`).join('')}</tr></tbody></table></div>
        <ul class="rules">${['r1', 'r2', 'r3', 'r4'].map(k => `<li>${t('sa.i.' + k)}</li>`).join('')}</ul>
        <button class="btn sec" id="impSample" style="margin-top:4px">${t('sa.i.sample')}</button>
        <div class="fgrid" style="grid-template-columns:1fr;margin-top:16px">
          <div class="field"><span class="flabel">${t('sa.i.file')}</span>
            <div class="filepick"><label class="btn sec">${t('sa.i.pick')}<input type="file" id="impFile" accept=".csv,text/csv,text/plain"></label><span id="impName" class="empty">${t('sa.i.nofile')}</span></div></div>
          <label>${t('sa.i.orpaste')}<textarea id="impText" style="min-height:120px" placeholder="Раздел;Название;Размер;Цвет;Цена;Остаток&#10;Куртки;Бомбер;M;Хаки;35900;3"></textarea></label></div>
        <p class="err" id="impErr"></p><div id="impOk"></div>
        <button class="btn" id="impGo">${ic('rotate-ccw')} ${t('sa.i.go')}</button></div>
      <div class="card" style="grid-column:1/-1"><h2>${t('hi.title')}</h2>
        <div class="hintbox"><ol class="steps"><li>${t('hi.s1')}</li><li>${t('hi.s2')}</li><li>${t('hi.s3')}</li></ol></div>
        <div class="tw" style="margin-top:12px"><table class="t sample"><thead><tr>${['date', 'cat', 'name', 'size', 'color', 'qty', 'sum', 'pay'].map(k => `<th>${t('hi.c.' + k)}</th>`).join('')}</tr></thead>
          <tbody><tr><td>24.09.2026</td><td>Куртки</td><td>Бомбер</td><td>M</td><td>Хаки</td><td>1</td><td>35900</td><td>Kaspi</td></tr>
          <tr class="what">${['date', 'cat', 'name', 'size', 'color', 'qty', 'sum', 'pay'].map(k => `<td>${t('hi.d.' + k)}</td>`).join('')}</tr></tbody></table></div>
        <ul class="rules">${['r1', 'r2', 'r3', 'r4'].map(k => `<li>${t('hi.' + k)}</li>`).join('')}</ul>
        <button class="btn sec" id="hiSample" style="margin-top:4px">${t('hi.sample')}</button>
        <div class="fgrid" style="grid-template-columns:1fr;margin-top:16px">
          <div class="field"><span class="flabel">${t('sa.i.file')}</span><div class="filepick"><label class="btn sec">${t('sa.i.pick')}<input type="file" id="hiFile" accept=".csv,text/csv,text/plain"></label><span id="hiName" class="empty">${t('sa.i.nofile')}</span></div></div>
          <label>${t('sa.i.orpaste')}<textarea id="hiText" style="min-height:110px" placeholder="Дата;Раздел;Название;Размер;Цвет;Количество;Сумма;Оплата"></textarea></label>
          <label class="switch"><input type="checkbox" id="hiCreate" checked>${t('hi.create')}</label></div>
        <p class="err" id="hiErr"></p><div id="hiOk"></div>
        <button class="btn" id="hiGo">${ic('rotate-ccw')} ${t('hi.go')}</button>
        <h3 style="margin-top:18px;font-size:1rem">${t('hi.batches')}</h3><div id="hiBatches"><p class="empty">…</p></div></div>
      <div class="card"><h2>${t('sa.e.title')}</h2><p class="empty" style="margin-bottom:12px">${t('sa.e.hint')}</p>
        <div class="dlrow"><button class="btn" data-dl="stock">${t('sa.e.stock')}</button><p>${t('sa.e.stockd')}</p></div>
        <div class="dlrow"><button class="btn sec" data-dl="sales">${t('sa.e.sales')}</button><p>${t('sa.e.salesd')}</p></div></div></div>`;
    $('#impFile').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      const buf = await f.arrayBuffer();
      // 1С и Excel часто сохраняют CSV в Windows-1251: если UTF-8 даёт «�», читаем как 1251
      let text = new TextDecoder('utf-8').decode(buf);
      if (text.includes('�')) text = new TextDecoder('windows-1251').decode(buf);
      $('#impText').value = text;
      const n = text.split(/\r?\n/).filter(s => s.trim()).length;
      $('#impName').className = 'okmsg';
      $('#impName').innerHTML = `${ic('check')} ${esc(f.name)}: ${t('sa.i.picked', { n })}`;
    };
    // --- история продаж из 1С ---
    $('#hiFile').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      const buf = await f.arrayBuffer();
      let text = new TextDecoder('utf-8').decode(buf);
      if (text.includes('\uFFFD')) text = new TextDecoder('windows-1251').decode(buf);
      $('#hiText').value = text;
      $('#hiName').className = 'okmsg';
      $('#hiName').innerHTML = `${ic('check')} ${esc(f.name)}: ${t('sa.i.picked', { n: text.split(/\r?\n/).filter(s => s.trim()).length })}`;
    };
    async function loadBatches() {
      const box = $('#hiBatches'); if (!box) return;
      let list = []; try { list = await J('/api/admin/shop/import/history'); } catch { return; }
      const d = ts => new Date(ts).toLocaleDateString(LOCALE, { timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit', year: 'numeric' });
      box.innerHTML = list.length ? list.map(b => `<div class="rsale"><div><b>${d(b.from)} – ${d(b.to)}</b> · ${fmt(b.revenue)}<small>${t('hi.batch', { n: b.orders, t: dt(b.at) })}</small></div><button type="button" class="btn sec sm" data-hiundo="${b.batch}">${t('hi.undo')}</button></div>`).join('') : `<p class="empty">${t('hi.nobatches')}</p>`;
    }
    loadBatches();
    el.onclick = async e => {
      if (e.target.closest('#hiSample')) {
        const csv = '\ufeff' + ['Дата;Раздел;Название;Размер;Цвет;Количество;Сумма;Оплата', '24.09.2026;Куртки;Бомбер;M;Хаки;1;35900;Kaspi', '25.09.2026;Платья;Платье миди;42;Чёрный;2;57000;Карта', '26.09.2026;Куртки;Бомбер;L;Хаки;1;35900;Наличные'].join('\r\n');
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
        a.download = 'alpha-showroom-istoriya-obrazec.csv'; document.body.appendChild(a); a.click(); a.remove();
        return;
      }
      if (e.target.closest('#hiGo')) {
        $('#hiErr').textContent = ''; $('#hiOk').innerHTML = '';
        const btn = $('#hiGo'); btn.disabled = true;
        try {
          const r = await post('/api/admin/shop/import/history', { csv: $('#hiText').value, create: $('#hiCreate').checked });
          const d = ts => new Date(ts).toLocaleDateString(LOCALE, { timeZone: 'Asia/Almaty' });
          $('#hiOk').innerHTML = `<p class="okmsg">${t('hi.ok', { n: r.orders, u: r.units, s: fmt(r.revenue), a: d(r.from), b: d(r.to) })}</p>${r.newProducts ? `<p class="empty">${t('hi.newp', { n: r.newProducts })}</p>` : ''}${r.returnsSkipped ? `<p class="empty">${t('hi.ret', { n: r.returnsSkipped })}</p>` : ''}${r.errorsTotal ? `<div class="warnbox" style="margin-top:8px"><b>${t('hi.errs', { n: r.errorsTotal })}</b><br>${r.errors.map(esc).join('<br>')}${r.errorsTotal > r.errors.length ? '<br>…' : ''}</div>` : ''}`;
          $('#hiText').value = ''; $('#hiName').className = 'empty'; $('#hiName').textContent = tp('sa.i.nofile'); loadBatches();
        } catch (ex) { $('#hiErr').textContent = ex.message; }
        btn.disabled = false; return;
      }
      const un = e.target.closest('[data-hiundo]');
      if (un) {
        if (!(await ask(tp('hi.undoq'), { ok: tp('hi.undo'), danger: true }))) return;
        try { await J('/api/admin/shop/import/history/' + un.dataset.hiundo, { method: 'DELETE' }); loadBatches(); } catch (ex) { say(ex.message); }
        return;
      }
      if (e.target.closest('#impSample')) {
        // образец открывается в Excel: «;» и BOM, чтобы кириллица не превратилась в кракозябры
        const csv = '﻿' + ['Раздел;Название;Размер;Цвет;Цена;Остаток', 'Куртки;Бомбер;S;Хаки;35900;2', 'Куртки;Бомбер;M;Хаки;35900;3', 'Платья;Платье миди;42;Чёрный;28500;1'].join('\r\n');
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
        a.download = 'alpha-showroom-obrazec.csv'; document.body.appendChild(a); a.click(); a.remove();
        return;
      }
      if (e.target.closest('#impGo')) {
        $('#impErr').textContent = ''; $('#impOk').innerHTML = '';
        try {
          const r = await post('/api/admin/shop/import', { csv: $('#impText').value });
          $('#impOk').innerHTML = `<p class="okmsg">${t('sa.i.ok', { p: r.products, v: r.variants, c: r.counted })}</p>${r.errors.length ? `<div class="warnbox" style="margin-top:8px">${r.errors.map(esc).join('<br>')}</div>` : ''}`;
        } catch (ex) { $('#impErr').textContent = ex.message; }
      }
      const dl = e.target.closest('[data-dl]');
      if (dl) {
        const r = await A(dl.dataset.dl === 'stock' ? '/api/admin/shop/stock.csv' : '/api/admin/shop/sales.csv?days=30');
        if (!r.ok) return;
        const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob());
        a.download = dl.dataset.dl === 'stock' ? 'alpha-showroom-stock.csv' : 'alpha-showroom-sales.csv';
        document.body.appendChild(a); a.click(); a.remove();
      }
    };
  }

  // ================= аналитика шоурума =================
  let statDays = 30;
  async function statsView() {
    const el = $('#view-sstats');
    const s = await J(API + '/stats?days=' + statDays);
    const dl = d => d === null || d === undefined ? '' : `<span class="delta ${d >= 0 ? 'up' : 'down'}" title="${esc(tp('ad.vsprev'))}">${d >= 0 ? '▲' : '▼'} ${Math.abs(d)}%</span>`;
    const max = Math.max(1, ...s.byDay.map(d => d.revenue));
    const payTotal = Object.values(s.pay).reduce((a, p) => a + p.sum, 0) || 1;
    const chTotal = s.channel.online.sum + s.channel.store.sum || 1;
    const topMax = Math.max(1, ...s.top.map(x => x.revenue));
    const sizeMax = Math.max(1, ...s.sizes.map(x => x.qty));
    const day = d => new Date(d + 'T00:00:00').toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit' });
    el.innerHTML = `<div class="bar"><h2 style="font-family:var(--serif);font-size:1.5rem;letter-spacing:0;text-transform:none;color:var(--espresso)">${t('sx.title')}</h2>
        <select id="statDays">${[7, 30, 90].map(d => `<option value="${d}" ${d === statDays ? 'selected' : ''}>${tp('ad.p' + d)}</option>`).join('')}</select></div>
      <div class="kpis">
        <div class="kpi"><span>${t('ad.revenue')}</span><b>${fmt(s.revenue)}${dl(s.delta.revenue)}</b><small>${t('sx.revenue.s')}</small></div>
        <div class="kpi"><span>${t('sx.orders')}</span><b>${num(s.orders)}${dl(s.delta.orders)}</b><small>${t('sx.units', { n: s.units })}</small></div>
        <div class="kpi"><span>${t('ad.avg')}</span><b>${fmt(s.avg)}</b><small>${t('sx.avg.s')}</small></div>
        <div class="kpi"><span>${t('sx.pending')}</span><b>${num(s.pending.n)}</b><small>${t('sx.pending.s', { sum: fmt(s.pending.sum), r: s.pending.reserves })}</small></div>
      </div>
      <div class="grid">
        <div class="card wide"><h2>${t('sx.byday')}</h2><div class="bars">${s.byDay.map(d => `<div style="height:${Math.max(2, d.revenue / max * 100)}%" data-t="${esc(day(d.day) + ' · ' + fmt(d.revenue))}"></div>`).join('')}</div>
          <div class="axis"><span>${day(s.byDay[0].day)}</span><span>${day(s.byDay.at(-1).day)}</span></div></div>
        <div class="card"><h2>${t('sx.top')}</h2>${s.top.length ? `<div class="list">${s.top.map(x => `<div><div class="r"><span>${esc(x.name)}</span><i>${t('sx.pcs', { n: x.qty })} · ${fmt(x.revenue)}</i></div><div class="meter"><div style="width:${x.revenue / topMax * 100}%"></div></div></div>`).join('')}</div>` : `<p class="empty">${t('sx.nosales')}</p>`}</div>
        <div class="card"><h2>${t('sx.cats')}</h2>${s.categories.length ? `<div class="list">${s.categories.map(c => `<div class="r"><span>${esc(c.name)}</span><i>${t('sx.pcs', { n: c.qty })} · ${fmt(c.revenue)}</i></div>`).join('')}</div>` : `<p class="empty">${t('sx.nosales')}</p>`}
          ${s.sizes.length ? `<h2 style="margin-top:18px">${t('sx.sizes')}</h2><div class="list">${s.sizes.map(x => `<div><div class="r"><span>${esc(x.size)}</span><i>${t('sx.pcs', { n: x.qty })}</i></div><div class="meter"><div style="width:${x.qty / sizeMax * 100}%"></div></div></div>`).join('')}</div>` : ''}</div>
        <div class="card"><h2>${t('sx.pay')}</h2>${Object.keys(s.pay).length ? `<div class="list">${Object.entries(s.pay).sort((a, b) => b[1].sum - a[1].sum).map(([k, p]) => `<div><div class="r"><span>${t('sx.pay.' + k)}</span><i>${p.n} · ${fmt(p.sum)} · ${Math.round(p.sum / payTotal * 100)}%</i></div><div class="meter"><div style="width:${p.sum / payTotal * 100}%"></div></div></div>`).join('')}</div>` : `<p class="empty">${t('sx.nosales')}</p>`}
          ${s.club && s.club.orders ? `<p class="empty" style="margin-top:10px">${t('sx.club', { n: s.club.orders, s: fmt(s.club.spent), c: s.club.cashback })}</p>` : ''}
          ${s.discounts && s.discounts.sum ? `<p class="empty" style="margin-top:6px">${t('ld.stat')}: ${s.discounts.n} · ${fmt(s.discounts.sum)}</p>` : ''}</div>
        <div class="card"><h2>${t('sx.channel')}</h2><div class="list">${['online', 'store'].map(k => `<div><div class="r"><span>${t('sx.ch.' + k)}</span><i>${s.channel[k].n} · ${fmt(s.channel[k].sum)}</i></div><div class="meter"><div style="width:${s.channel[k].sum / chTotal * 100}%"></div></div></div>`).join('')}</div></div>
        <div class="card"><h2>${t('sx.low')}</h2>${s.low.length ? `<div class="list">${s.low.map(x => `<div class="r"><span>${esc(x.name)}<small style="display:block;color:var(--muted);font-weight:500">${esc(vname(x))}</small></span><i><b style="color:var(--red)">${t('sx.left', { n: x.stock })}</b><br>${t('sx.sold30', { n: x.sold30 })}</i></div>`).join('')}</div>` : `<p class="empty">${t('sx.nolow')}</p>`}</div>
        <div class="card"><h2>${t('sx.dead')}</h2>${s.dead.length ? `<div class="list">${s.dead.map(x => `<div class="r"><span>${esc(x.name)}<small style="display:block;color:var(--muted);font-weight:500">${x.lastSale ? t('sx.lastsale', { n: x.days }) : t('sx.never', { n: x.days })}</small></span><i>${t('sx.pcs', { n: x.units })} · ${fmt(x.value)}</i></div>`).join('')}</div><p class="empty" style="margin-top:8px">${t('sx.dead.hint')}</p>` : `<p class="empty">${t('sx.nodead')}</p>`}</div>
        <div class="card wide"><h2>${t('sx.waiting')}</h2>${s.waiting.length ? `<div class="list">${s.waiting.map(x => `<div class="r"><span>${esc(x.name)} · ${esc(vname(x))}</span><i>${t('sx.waitn', { n: x.n })}</i></div>`).join('')}</div>` : `<p class="empty">${t('sx.nowait')}</p>`}</div>
      </div>`;
    $('#statDays').onchange = e => { statDays = +e.target.value; statsView(); };
  }

  // клиентки ждут размер: когда вариант снова есть, продавец пишет в WhatsApp и отмечает «сообщили»
  async function waitBlock() {
    const list = await J(API + '/waitlist');
    if (!list.length) return '';
    const wa = w => `https://wa.me/${encodeURIComponent(String(w.phone).replace(/\D/g, ''))}?text=${encodeURIComponent(tp('sw.text', { name: w.name || '', item: w.product + ' (' + vname(w) + ')' }))}`;
    return `<div class="card" style="margin-top:18px"><h2>${t('sw.title')} · ${list.length}</h2><div class="list">${list.map(w => `<div class="r" style="align-items:center">
        <span>${esc(w.product)} · ${esc(vname(w))}<small style="display:block;color:var(--muted);font-weight:500">${esc(w.name || '—')} · ${esc(w.phone)} · ${dt(w.createdAt)}</small></span>
        <span style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;justify-content:flex-end">${w.stock > 0 ? `<b class="paid">${t('sw.back', { n: w.stock })}</b><a class="btn sm" href="${esc(wa(w))}" target="_blank" rel="noopener">${ic('message-circle')} WhatsApp</a>` : `<i>${t('sw.notyet')}</i>`}<button class="btn sec sm" data-wdone="${w.id}">${t('sw.done')}</button></span></div>`).join('')}</div></div>`;
  }

  window.SHOP = {
    load(v) {
      clearTimeout(pollT);
      const run = { sstats: statsView, sorders: orders, sprod: products, sstock: stock, ssale: sale, simport: importView }[v];
      return run && run().catch(e => { if (e.message) $('#view-' + v).innerHTML = `<p class="err">${esc(e.message)}</p>`; });
    }
  };
})();
