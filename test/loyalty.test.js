// Скидки шоурума: постоянной клиентке по сумме покупок (5/10/15%) и за крупный чек (5% от 100 000 ₸); берётся большая.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminHeaders, uniquePhone } = require('./helpers');

let S, A, B, SEL;
before(async () => {
  S = await startServer();
  A = await adminHeaders(S.call);
  B = { 'x-staff-token': (await S.call('POST', '/api/staff/login', { pin: '1234', locationId: 'all' })).json.token };
  await S.call('POST', '/api/admin/staff', { name: 'Продавец', role: 'seller', pin: '55443322' }, A);
  SEL = { 'x-staff-token': (await S.call('POST', '/api/staff/login', { pin: '55443322', locationId: 'alfarabi5' })).json.token };
});
after(() => S.stop());

async function variant(minStock = 3) {
  const d = (await S.call('GET', '/api/admin/shop/products', undefined, A)).json;
  for (const p of d.products) for (const v of p.variants) if (p.active && v.stock >= minStock && p.price < 50000) return { v, p };
  throw new Error('нет товара');
}
const sale = (items, extra = {}, h = A) => S.call('POST', h === A ? '/api/admin/shop/sale' : '/api/staff/shop/sale', { payment: 'card', items, ...extra }, h);

describe('скидки шоурума', () => {
  test('настройки по умолчанию: 300/600 тыс и 1 млн → 5/10/15%, чек от 100 000 → 5%', async () => {
    const L = (await S.call('GET', '/api/admin/shop/loyalty', undefined, A)).json;
    assert.deepEqual(L.tiers.map(t => [t.from, t.pct]), [[300000, 5], [600000, 10], [1000000, 15]]);
    assert.deepEqual(L.check, { from: 100000, pct: 5 });
    const pub = (await S.call('GET', '/api/shop/loyalty')).json;
    assert.deepEqual(pub.tiers, L.tiers, 'корзина видит те же пороги');
  });
  test('за чек от 100 000 ₸ скидка 5% любому покупателю, меньше — без скидки', async () => {
    const { v, p } = await variant();
    const small = await sale([{ variantId: v.id, qty: 1 }]);
    assert.equal(small.status, 201); assert.equal(small.json.discount, 0); assert.equal(small.json.total, p.price);
    const all = (await S.call('GET', '/api/admin/shop/products', undefined, A)).json.products.flatMap(p => p.variants.map(v => ({ p, v })));
    const big = all.find(x => x.p.active && x.p.price > 0 && x.v.stock >= Math.ceil(100000 / x.p.price) && Math.ceil(100000 / x.p.price) <= 50);
    const qty = Math.ceil(100000 / big.p.price);
    const r = await sale([{ variantId: big.v.id, qty }]);
    const gross = big.p.price * qty;
    assert.equal(r.status, 201);
    assert.equal(r.json.discountPct, 5); assert.equal(r.json.discount, Math.floor(gross * 0.05));
    assert.equal(r.json.total, gross - r.json.discount); assert.equal(r.json.discountKind, 'check');
  });
  test('менять скидки может только владелец, с проверкой', async () => {
    assert.equal((await S.call('PUT', '/api/admin/shop/loyalty', { tiers: [], check: { from: 1, pct: 1 } }, SEL)).status, 401);
    const bad = await S.call('PUT', '/api/admin/shop/loyalty', { tiers: [{ from: 1000, pct: 10 }, { from: 5000, pct: 5 }], check: { from: 100000, pct: 5 } }, A);
    assert.equal(bad.status, 400, 'за большую сумму скидка меньше нельзя');
    assert.equal((await S.call('PUT', '/api/admin/shop/loyalty', { tiers: [{ from: 1000, pct: 60 }], check: { from: 1, pct: 5 } }, A)).status, 400, 'больше 50% нельзя');
    // для проверки ступеней: маленькие пороги
    const ok = await S.call('PUT', '/api/admin/shop/loyalty', { tiers: [{ from: 1000, pct: 5 }, { from: 50000, pct: 10 }], check: { from: 10000000, pct: 5 } }, A);
    assert.equal(ok.status, 200); assert.equal(ok.json.tiers.length, 2);
  });

  const phone = uniquePhone();
  let card;
  test('постоянная скидка растёт с суммой покупок; продавец видит её в карточке', async () => {
    assert.equal((await S.call('POST', '/api/club/join', { phone, name: 'Асель', consent: true })).status, 200);
    card = (await S.call('GET', '/api/me')).json.card;
    const { v, p } = await variant();
    const first = await sale([{ variantId: v.id, qty: 1 }], { club: phone });
    assert.equal(first.json.discount, 0, 'первая покупка без скидки');
    const look = (await S.call('POST', '/api/staff/shop/club', { code: phone }, SEL)).json;
    assert.equal(look.loyal.spent, p.price); assert.equal(look.loyal.pct, p.price >= 1000 ? 5 : 0);
    assert.equal(look.loyal.next.pct, 10);
    const second = await sale([{ variantId: v.id, qty: 1 }], { club: phone }, SEL);
    assert.equal(second.status, 201);
    assert.equal(second.json.discountPct, 5); assert.equal(second.json.discountKind, 'loyal');
    assert.equal(second.json.total, p.price - Math.floor(p.price * 0.05));
    assert.equal(second.json.cashback, Math.floor(second.json.total * 3 / 100), 'кэшбэк от суммы со скидкой');
  });
  test('скидка и бонусы вместе: сначала скидка, бонусы до 30% от суммы со скидкой', async () => {
    await S.call('POST', '/api/staff/club/earn', { code: phone, check: 200000 }, B);
    const { v, p } = await variant();
    const look = (await S.call('POST', '/api/admin/shop/club', { code: card }, A)).json, bal = look.bonus;
    const disc = Math.floor(p.price * look.loyal.pct / 100), after = p.price - disc, max = Math.min(bal, Math.floor(after * 0.3));
    assert.ok(max > 0);
    assert.equal((await sale([{ variantId: v.id, qty: 1 }], { club: card, useBonus: max + 1 })).status, 400);
    const r = await sale([{ variantId: v.id, qty: 1 }], { club: card, useBonus: max });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.discount, disc); assert.equal(r.json.bonusUsed, max); assert.equal(r.json.toPay, after - max);
    const st = (await S.call('GET', '/api/admin/shop/stats?days=7', undefined, A)).json;
    assert.ok(st.discounts.n >= 2 && st.discounts.sum >= disc);
    const csv = (await S.call('GET', '/api/admin/shop/sales.csv', undefined, A)).text;
    assert.match(csv.split('\n')[0], /Скидка/);
    assert.match(csv, new RegExp(`;${after};${max};${after - max};${disc}`));
  });
  test('возвращённая продажа не считается в сумму покупок', async () => {
    const before = (await S.call('POST', '/api/admin/shop/club', { code: phone }, A)).json.loyal.spent;
    const { v } = await variant();
    const r = await sale([{ variantId: v.id, qty: 1 }], { club: phone });
    assert.equal((await S.call('POST', `/api/admin/shop/sales/${r.json.token}/return`, { reason: 'ошибочно пробили' }, A)).status, 200);
    assert.equal((await S.call('POST', '/api/admin/shop/club', { code: phone }, A)).json.loyal.spent, before);
  });
  test('онлайн: постоянная скидка только с картой, подтверждённой на кассе', async () => {
    const { v, p } = await variant();
    const order = () => S.call('POST', '/api/shop/orders', { name: 'Асель', phone, delivery: 'pickup', payment: 'cash', consent: true, items: [{ variantId: v.id, qty: 1 }] });
    const before = await order();
    assert.equal((await S.call('GET', '/api/shop/orders/' + before.json.token)).json.discount, 0, 'по одному номеру скидку не дают');
    const me0 = (await S.call('GET', '/api/shop/loyalty')).json.me;
    assert.equal(me0.verified, false); assert.ok(me0.pct >= 5);
    assert.equal((await S.call('POST', '/api/staff/club/verify', { code: card }, B)).status, 200);
    const after = await order();
    const o = (await S.call('GET', '/api/shop/orders/' + after.json.token)).json;
    assert.ok(o.discountPct >= 5); assert.equal(o.total, p.price - Math.floor(p.price * o.discountPct / 100));
    assert.equal((await S.call('GET', '/api/shop/loyalty')).json.me.verified, true);
  });
});
