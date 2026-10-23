// Клуб без SMS: карта с QR, бонусы на номер, списание только на кассе по QR.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminHeaders, orderBody, uniquePhone } = require('./helpers');
const { qrMatrix } = require('../public/qr.js');

let S, B, guest;
before(async () => {
  S = await startServer();
  const L = await S.call('POST', '/api/staff/login', { pin: '1234', locationId: 'all' });
  B = { 'x-staff-token': L.json.token };
});
after(() => S.stop());

// отдельная «телефонная» сессия гостя: свои cookie
async function asGuest(fn) { const saved = { ...S.jar }; for (const k of Object.keys(S.jar)) delete S.jar[k]; try { return await fn(); } finally { for (const k of Object.keys(S.jar)) delete S.jar[k]; Object.assign(S.jar, saved); } }

describe('карта клуба', () => {
  const phone = uniquePhone();
  let card;
  test('вступление по номеру без кода: появляется карта с QR', async () => {
    const r = await S.call('POST', '/api/club/join', { phone, name: 'Аружан', consent: true });
    assert.equal(r.status, 200);
    const me = (await S.call('GET', '/api/me')).json;
    assert.match(me.card, /^ALPHA-CLUB:[A-Za-z0-9_-]{20}$/);
    assert.equal(me.canSpendOnline, false);
    card = me.card; guest = { ...S.jar };
    assert.equal(qrMatrix(card).length, 29, 'текст карты помещается в QR');
  });
  test('чужой телефон не откроет уже выданную карту', async () => {
    await asGuest(async () => {
      const r = await S.call('POST', '/api/club/join', { phone, name: 'Злоумышленник', consent: true });
      assert.equal(r.status, 409); assert.equal(r.json.code, 'card_exists');
      assert.equal((await S.call('GET', '/api/me')).json.customer, null);
    });
  });
  test('онлайн-заказ: кэшбэк на номер, онлайн бонусами по карте не платят', async () => {
    const o = await S.call('POST', '/api/orders', orderBody({ phone, useBonus: true }));
    assert.equal(o.status, 201);
    const v = (await S.call('GET', '/api/orders/' + o.json.token)).json;
    assert.equal(v.bonusUsed, 0); assert.ok(v.cashback > 0 || v.member);
  });
  test('гость без карты с номером участника тоже копит бонусы на этот номер', async () => {
    await asGuest(async () => {
      const o = await S.call('POST', '/api/orders', orderBody({ phone }));
      const v = (await S.call('GET', '/api/orders/' + o.json.token)).json;
      assert.equal(v.member, true, 'заказ привязан к участнику по номеру');
    });
  });
  test('касса: по номеру только начислить, по QR — начислить и списать до половины чека', async () => {
    const byPhone = await S.call('POST', '/api/staff/club/lookup', { code: phone }, B);
    assert.equal(byPhone.status, 200); assert.equal(byPhone.json.byQr, false);
    assert.equal((await S.call('POST', '/api/staff/club/spend', { code: phone, check: 2000 }, B)).status, 403);
    const earn = await S.call('POST', '/api/staff/club/earn', { code: phone, check: 4000 }, B);
    assert.equal(earn.json.added, 200);
    const look = await S.call('POST', '/api/staff/club/lookup', { code: card }, B);
    assert.equal(look.json.byQr, true); assert.equal(look.json.bonus, 200);
    assert.equal((await S.call('POST', '/api/staff/club/spend', { code: card, check: 300, amount: 200 }, B)).status, 400, 'больше половины чека нельзя');
    const sp = await S.call('POST', '/api/staff/club/spend', { code: card, check: 1000, amount: 150 }, B);
    assert.equal(sp.status, 200); assert.equal(sp.json.spent, 150); assert.equal(sp.json.toPay, 850); assert.equal(sp.json.bonus, 50);
  });
  test('перевыпуск: менеджер сбрасывает карту, старый QR больше не работает, номер можно привязать заново', async () => {
    assert.equal((await S.call('POST', '/api/staff/club/reset', { code: phone }, B)).status, 200);
    assert.equal((await S.call('POST', '/api/staff/club/lookup', { code: card }, B)).status, 404);
    await asGuest(async () => {
      assert.equal((await S.call('POST', '/api/club/join', { phone, consent: true })).status, 200);
      const me = (await S.call('GET', '/api/me')).json;
      assert.notEqual(me.card, card); assert.equal(me.customer.bonus, 50, 'бонусы сохранились');
    });
  });
  test('без входа персонала касса клуба закрыта', async () => {
    assert.equal((await S.call('POST', '/api/staff/club/lookup', { code: phone })).status, 401);
  });
});
void adminHeaders;
