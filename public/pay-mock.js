const { LANG } = window.I18N;
const qs = new URLSearchParams(location.search);
const tk = qs.get('t');
// одна демо-оплата на кофейню и шоурум: kind=shop ведёт к заказу шоурума
const shop = qs.get('kind') === 'shop';
const back = shop ? '/shop-order.html?t=' + tk : '/track.html?t=' + tk;
const fmt = n => n.toLocaleString('ru-RU').replace(/ /g, ' ') + ' ₸';
fetch((shop ? '/api/shop/orders/' : '/api/orders/') + tk, { headers: { 'x-lang': LANG } }).then(r => r.json()).then(o => {
  if (o.error) throw 0;
  document.getElementById('sum').textContent = fmt(shop ? o.total : o.payable);
  document.getElementById('where').textContent = shop ? t('pm.shop', { n: o.number }) : t('pm.order', { n: o.number, loc: o.location });
  if (o.paid) location.replace(back);
}).catch(() => { document.getElementById('err').textContent = t('pm.nf'); document.getElementById('btn').disabled = true; });
document.getElementById('f').onsubmit = async e => {
  e.preventDefault();
  const b = document.getElementById('btn'); b.disabled = true; b.textContent = t('pm.processing');
  await new Promise(r => setTimeout(r, 1200));
  const r = await fetch('/api/mock-pay/' + tk, { method: 'POST', headers: { 'x-lang': LANG } });
  if (r.ok) location.href = back;
  else { document.getElementById('err').textContent = t('pm.fail'); b.disabled = false; b.textContent = t('pm.pay'); }
};
