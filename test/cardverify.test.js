// Подтверждение карты клуба на кассе: только после него бонусы можно тратить в онлайн-заказах кофейни и шоурума.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminHeaders, orderBody, uniquePhone } = require('./helpers');

let S, A, B;
before(async () => {
  S = await startServer();
  A = await adminHeaders(S.call);
  B = { 'x-staff-token': (await S.call('POST', '/api/staff/login', { pin: '1234', locationId: 'all' })).json.token };
});
after(() => S.stop());

async function variant() {
  const d = (await S.call('GET', '/api/admin/shop/products', undefined, A)).json;
  for (const p of d.products) for (const v of p.variants) if (p.active && v.stock >= 2) return { v, p };
  throw new Error('нет товара');
}

describe('подтверждение карты и бонусы онлайн', () => {
  const phone = uniquePhone();
  let card;
  test('гостья вступает в клуб и копит бонусы на кассе', async () => {
    assert.equal((await S.call('POST', '/api/club/join', { phone, name: 'Жанна', consent: true })).status, 200);
    const me = (await S.call('GET', '/api/me')).json;
    card = me.card;
    assert.equal(me.canSpendOnline, false); assert.equal(me.cardVerified, false);
    assert.equal((await S.call('POST', '/api/staff/club/earn', { code: phone, check: 40000 }, B)).json.added, 2000);
  });
  test('до подтверждения онлайн бонусами не платят', async () => {
    const o = await S.call('POST', '/api/orders', orderBody({ phone, useBonus: true }));
    assert.equal((await S.call('GET', '/api/orders/' + o.json.token)).json.bonusUsed, 0);
  });
  test('подтвердить можно только по QR, не по номеру', async () => {
    assert.equal((await S.call('POST', '/api/staff/club/verify', { code: phone }, B)).status, 403);
    const r = await S.call('POST', '/api/staff/club/verify', { code: card }, B);
    assert.equal(r.status, 200); assert.equal(r.json.verified, true);
    const me = (await S.call('GET', '/api/me')).json;
    assert.equal(me.canSpendOnline, true); assert.equal(me.cardVerified, true);
  });
  test('после подтверждения онлайн-заказ кофейни оплачивается бонусами до половины', async () => {
    const o = await S.call('POST', '/api/orders', orderBody({ phone, useBonus: true }));
    assert.equal(o.status, 201);
    const v = (await S.call('GET', '/api/orders/' + o.json.token)).json;
    assert.ok(v.bonusUsed > 0 && v.bonusUsed <= Math.floor(v.total / 2), JSON.stringify(v));
    assert.equal(v.payable, v.total - v.bonusUsed);
  });
  test('онлайн-заказ шоурума: бонусами до 30%, к оплате остаток, отмена возвращает бонусы', async () => {
    const before = (await S.call('GET', '/api/me')).json.customer.bonus;
    const { v, p } = await variant();
    const o = await S.call('POST', '/api/shop/orders', { name: 'Жанна', phone, delivery: 'pickup', payment: 'cash', useBonus: true, consent: true, items: [{ variantId: v.id, qty: 1 }] });
    assert.equal(o.status, 201);
    const so = (await S.call('GET', '/api/shop/orders/' + o.json.token)).json;
    const want = Math.min(before, Math.floor(p.price * 30 / 100));
    assert.equal(so.bonusUsed, want); assert.equal(so.payable, p.price - want);
    assert.equal((await S.call('GET', '/api/me')).json.customer.bonus, before - want);
    assert.equal((await S.call('PATCH', '/api/admin/shop/orders/' + o.json.token, { status: 'cancelled' }, A)).status, 200);
    assert.equal((await S.call('GET', '/api/me')).json.customer.bonus, before, 'бонусы вернулись');
  });
  test('лимит 3 списания в сутки общий для кассы и онлайна', async () => {
    // уже было 2 списания онлайн (кофейня и шоурум); третье на кассе, четвёртое онлайн не пройдёт
    assert.equal((await S.call('POST', '/api/staff/club/spend', { code: card, check: 1000, amount: 10 }, B)).status, 200);
    const o = await S.call('POST', '/api/orders', orderBody({ phone, useBonus: true }));
    assert.equal(o.status, 400); assert.match(o.json.error, /3 списания/);
    assert.equal((await S.call('POST', '/api/orders', orderBody({ phone }))).status, 201, 'без бонусов заказ проходит');
  });
  test('перевыпуск карты снимает подтверждение', async () => {
    assert.equal((await S.call('POST', '/api/staff/club/reset', { code: phone }, B)).status, 200);
    assert.equal((await S.call('POST', '/api/club/join', { phone, consent: true })).status, 200);
    const me = (await S.call('GET', '/api/me')).json;
    assert.equal(me.cardVerified, false); assert.equal(me.canSpendOnline, false);
  });
  test('продавец шоурума тоже может подтвердить карту в зале', async () => {
    const c = await S.call('POST', '/api/admin/staff', { name: 'Продавец 2', role: 'seller', pin: '77889900' }, A);
    assert.equal(c.status, 201);
    const SEL = { 'x-staff-token': (await S.call('POST', '/api/staff/login', { pin: '77889900', locationId: 'alfarabi5' })).json.token };
    const card2 = (await S.call('GET', '/api/me')).json.card;
    assert.equal((await S.call('POST', '/api/staff/shop/club/verify', { code: phone }, SEL)).status, 403, 'по номеру нельзя');
    const r = await S.call('POST', '/api/staff/shop/club/verify', { code: card2 }, SEL);
    assert.equal(r.status, 200); assert.equal(r.json.verified, true);
  });
});
