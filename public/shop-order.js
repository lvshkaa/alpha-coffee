// Экран после заказа в шоуруме: окно «Оплата прошла» / «Заказ оформлен».
// Самовывоз — адрес, часы и тёплые слова; доставка — свяжемся и передадим курьеру. Статус обновляется сам.
const $ = s => document.querySelector(s);
const fmt = n => n.toLocaleString('ru-RU').replace(/ /g, ' ') + ' ₸';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const token = new URLSearchParams(location.search).get('t') || '';
// номер как его вводят (10 или 11 цифр, с 8 или 7) показываем в одном виде: +7 702 948 62 94
const phone = p => { let d = String(p || '').replace(/\D/g, ''); if (d.length === 10) d = '7' + d; if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1); return d.length === 11 ? `+7 ${d.slice(1, 4)} ${d.slice(4, 7)} ${d.slice(7, 9)} ${d.slice(9)}` : p; };

const until = ts => new Date(ts).toLocaleString(window.I18N.LOCALE, { timeZone: 'Asia/Almaty', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
function render(o) {
  const I = o.info || {}, dl = o.delivery === 'delivery';
  const wa = I.whatsapp ? `https://wa.me/${encodeURIComponent(I.whatsapp)}?text=${encodeURIComponent(tp('so.wa', { n: o.number }))}` : '';
  const items = `<div class="list">${o.items.map(i => `<div class="row"><span>${i.qty} × ${esc(i.name)}<small>${esc([i.color, i.size].filter(Boolean).join(' · '))}</small></span><span>${fmt(i.unit * i.qty)}</span></div>`).join('')}
    ${o.discount ? `<div class="row"><span>${t('ld.line', { p: o.discountPct })}</span><span>−${fmt(o.discount)}</span></div>` : ''}
    <div class="row sum"><span>${t('cart.total')}</span><span>${fmt(o.total)}</span></div>
    ${o.bonusUsed ? `<div class="row"><span>${t('shb.minus')}</span><span>−${fmt(o.bonusUsed)}</span></div><div class="row sum"><span>${t('shb.topay')}</span><span>${fmt(o.payable)}</span></div>` : ''}
    ${o.member && o.cashback ? `<div class="row club"><span>${t(o.cashbackDone ? 'so.club.done' : 'so.club.wait')}</span><span>+${o.cashback}</span></div>` : ''}</div>`;
  const back = `<a class="back" href="/shop.html">← ${t('so.back')}</a>`;

  if (o.status === 'awaiting_payment') {
    $('#out').innerHTML = `<div class="status">${t('so.h.pay')}</div><div class="hint">${t('so.t.pay')}</div>
      ${o.payUrl ? `<a class="paybtn" href="${esc(o.payUrl)}">${t('so.pay')}</a>` : ''}${items}${back}`;
    return false;
  }
  if (o.status === 'cancelled') {
    $('#out').innerHTML = `<div class="status">${t('so.h.cancelled')}</div><div class="hint">${t('so.t.cancelled')}</div>${items}${back}`;
    return true;
  }
  // успех: оплатили онлайн или оформили с оплатой при получении
  const title = o.paid && o.payment === 'online' ? t('so.ok.paid') : o.payment === 'reserve' ? t('so.r.title') : t('so.ok.placed');
  const next = dl
    ? `<div class="okbox"><b>${t('so.dl.title')}</b><p>${t('so.dl.text', { phone: esc(phone(o.phone)) })}</p><p class="addr">${ic('truck')} ${esc(o.address)}</p></div>`
    : `<div class="okbox"><b>${t('so.pu.title')}</b><p class="addr">${ic('map-pin')} ${t('so.pu.where', { addr: esc(I.address || '') })}</p><p class="addr">${ic('clock')} ${t('so.pu.hours', { h: esc(I.hours || '') })}</p><p>${o.payment === 'reserve' ? t('so.r.text', { d: esc(until(o.reserveUntil)) }) : t('so.pu.text')}</p></div>`;
  const stage = o.status === 'new' ? '' : `<div class="stage">${ic('check')} ${t(dl ? 'so.st.d.' + o.status : 'so.st.p.' + o.status)}</div>`;
  $('#out').innerHTML = `<div class="okicon">${ic('check')}</div>
    <div class="status">${title}</div>
    <div class="hint">${t('so.ok.num', { n: o.number })}${!o.paid ? ' · ' + t(o.payment === 'reserve' ? 'so.reserve' : 'so.cash') : ''}</div>
    ${stage}${next}
    <p class="bye">${t(dl ? 'so.dl.bye' : 'so.pu.bye')}</p>
    ${wa ? `<a class="wabtn" href="${esc(wa)}" target="_blank" rel="noopener">${ic('message-circle')} ${t('so.wa.btn')}</a>` : ''}
    <details class="items"><summary>${t('so.items', { n: o.items.reduce((s, i) => s + i.qty, 0) })} · ${fmt(o.payable ?? o.total)}</summary>${items}</details>
    ${back}`;
  if (window.icInit) icInit();
  return o.status === 'done';
}

async function load() {
  try {
    const o = await DS.api('/api/shop/orders/' + encodeURIComponent(token));
    if (!render(o)) setTimeout(load, 15000);
  } catch (e) {
    $('#out').innerHTML = `<p class="hint">${esc(e.message)}</p><a class="back" href="/shop.html">← ${t('so.back')}</a>`;
  }
}
load();
