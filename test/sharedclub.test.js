// Общий клуб кофейни и шоурума: бонусы за одежду, списание в зале шоурума, возврат при отмене, лимит списаний.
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

async function asGuest(fn) { const saved = { ...S.jar }; for (const k of Object.keys(S.jar)) delete S.jar[k]; try { return await fn(); } finally { for (const k of Object.keys(S.jar)) delete S.jar[k]; Object.assign(S.jar, saved); } }
const bonusOf = async code => (await S.call('POST', '/api/staff/club/lookup', { code }, B)).json.bonus;
async function variant(minStock = 3) {
  const d = (await S.call('GET', '/api/admin/shop/products', undefined, A)).json;
  for (const p of d.products) for (const v of p.variants) if (p.active && v.stock >= minStock) return { v, p };
  throw new Error('нет товара на складе');
}

describe('общий клуб кофейни и шоурума', () => {
  const phone = uniquePhone();
  let card;
  test('гостья вступает в клуб в кофейне', async () => {
    await asGuest(async () => {
      assert.equal((await S.call('POST', '/api/club/join', { phone, name: 'Дана', consent: true })).status, 200);
      card = (await S.call('GET', '/api/me')).json.card;
    });
    assert.ok(card);
  });
  test('онлайн-заказ в шоуруме: кэшбэк 3% начисляется только после выдачи', async () => {
    const { v, p } = await variant();
    const r = await S.call('POST', '/api/shop/orders', { name: 'Дана', phone, delivery: 'pickup', payment: 'cash', consent: true, items: [{ variantId: v.id, qty: 1 }] });
    assert.equal(r.status, 201);
    const o = (await S.call('GET', '/api/shop/orders/' + r.json.token)).json;
    assert.equal(o.member, true); assert.equal(o.cashback, Math.floor(p.price * 3 / 100)); assert.equal(o.cashbackDone, false);
    assert.equal(await bonusOf(phone), 0, 'до выдачи бонусов нет');
    assert.equal((await S.call('PATCH', '/api/admin/shop/orders/' + r.json.token, { status: 'done' }, A)).status, 200);
    assert.equal(await bonusOf(phone), Math.floor(p.price * 3 / 100));
    // отмена выданного заказа забирает кэшбэк назад
    assert.equal((await S.call('PATCH', '/api/admin/shop/orders/' + r.json.token, { status: 'cancelled' }, A)).status, 200);
    assert.equal(await bonusOf(phone), 0);
    // отменённый заказ нельзя снова «выдать»: иначе кэшбэк начислился бы второй раз
    const again = await S.call('PATCH', '/api/admin/shop/orders/' + r.json.token, { status: 'done' }, A);
    assert.equal(again.status, 409);
    assert.equal(await bonusOf(phone), 0);
  });
  test('бонусы за кофе тратятся в шоуруме: по QR до 30% чека, по номеру только начислить', async () => {
    await S.call('POST', '/api/staff/club/earn', { code: phone, check: 40000 }, B); // +2000 в кофейне
    assert.equal(await bonusOf(phone), 2000);
    const { v, p } = await variant();
    const look = await S.call('POST', '/api/admin/shop/club', { code: card }, A);
    assert.equal(look.status, 200); assert.equal(look.json.byQr, true); assert.equal(look.json.maxBonusPercent, 30);
    const items = [{ variantId: v.id, qty: 1 }];
    const tooMuch = await S.call('POST', '/api/admin/shop/sale', { payment: 'card', club: card, useBonus: Math.floor(p.price * 0.3) + 1, items }, A);
    assert.equal(tooMuch.status, 400, 'больше 30% чека или больше баланса нельзя');
    const byPhone = await S.call('POST', '/api/admin/shop/sale', { payment: 'card', club: phone, useBonus: 100, items }, A);
    assert.equal(byPhone.status, 400, 'по номеру списывать нельзя');
    const sale = await S.call('POST', '/api/admin/shop/sale', { payment: 'card', club: card, useBonus: 1000, items }, A);
    assert.equal(sale.status, 201);
    assert.equal(sale.json.bonusUsed, 1000); assert.equal(sale.json.toPay, p.price - 1000);
    assert.equal(sale.json.cashback, Math.floor((p.price - 1000) * 3 / 100));
    assert.equal(sale.json.bonus, 2000 - 1000 + sale.json.cashback);
    assert.equal(await bonusOf(phone), sale.json.bonus, 'тот же баланс виден на кассе кофейни');
    // в выгрузке для бухгалтера видно, сколько оплачено бонусами и сколько деньгами
    const csv = (await S.call('GET', '/api/admin/shop/sales.csv', undefined, A)).text;
    assert.match(csv, new RegExp(`;${p.price};1000;${p.price - 1000}`));
    const st = (await S.call('GET', '/api/admin/shop/stats?days=7', undefined, A)).json;
    assert.equal(st.pay.bonus.sum, 1000); assert.ok(st.club.orders >= 1);
  });
  test('продавец находит участницу и проводит продажу с бонусами', async () => {
    const c = await S.call('POST', '/api/admin/staff', { name: 'Продавец', role: 'seller', pin: '66778899' }, A);
    assert.equal(c.status, 201);
    const L = await S.call('POST', '/api/staff/login', { pin: '66778899', locationId: 'alfarabi5' });
    const SEL = { 'x-staff-token': L.json.token };
    const look = await S.call('POST', '/api/staff/shop/club', { code: card }, SEL);
    assert.equal(look.status, 200); assert.match(look.json.phone, /\*\*\*/, 'продавец видит только часть номера');
    const { v } = await variant();
    const r = await S.call('POST', '/api/staff/shop/sale', { payment: 'kaspi', club: card, useBonus: 10, items: [{ variantId: v.id, qty: 1 }] }, SEL);
    assert.equal(r.status, 201);
  });
  test('не больше 3 списаний по карте за сутки (кофейня и шоурум вместе)', async () => {
    assert.equal((await S.call('POST', '/api/staff/club/spend', { code: card, check: 1000, amount: 10 }, B)).status, 200);
    const fourth = await S.call('POST', '/api/staff/club/spend', { code: card, check: 1000, amount: 10 }, B);
    assert.equal(fourth.status, 429);
    const { v } = await variant();
    const sale = await S.call('POST', '/api/admin/shop/sale', { payment: 'card', club: card, useBonus: 10, items: [{ variantId: v.id, qty: 1 }] }, A);
    assert.equal(sale.status, 400); assert.match(sale.json.error, /списания за сутки/);
    // начислять при этом можно
    assert.equal((await S.call('POST', '/api/staff/club/earn', { code: card, check: 1000 }, B)).status, 200);
  });
  test('кофейня: онлайн-заказ участницы по номеру по-прежнему копит бонусы', async () => {
    await asGuest(async () => {
      const o = await S.call('POST', '/api/orders', orderBody({ phone }));
      assert.equal(o.status, 201);
      assert.equal((await S.call('GET', '/api/orders/' + o.json.token)).json.member, true);
    });
  });
});
