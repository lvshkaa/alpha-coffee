// Защита оплаты: заказ оплачивается только подписанным уведомлением с верной суммой, один раз.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startServer, adminHeaders, orderBody } = require('./helpers');
const { sign } = require('./fixtures/pay-signed');

let S, A;
before(async () => {
  S = await startServer({ PAYMENT_PROVIDER: 'signed', TEST_PAYMENT_PROVIDER_FILE: path.join(__dirname, 'fixtures', 'pay-signed.js') });
  A = await adminHeaders(S.call);
});
after(() => S.stop());

let ev = 0;
const hook = (body, sig) => { const raw = JSON.stringify(body); return S.call('POST', '/api/payments/webhook', raw, { 'x-signature': sig ?? sign(raw) }); };
const paidEvent = (token, amount, extra = {}) => ({ order: token, status: 'paid', amount, currency: 'KZT', payment_id: 'ext-' + token, event_id: 'ev-' + (++ev), ...extra });

describe('оплата через Kaspi: сверка уведомлений', () => {
  let token, payable;
  test('онлайн-заказ ждёт оплаты и ведёт в Kaspi', async () => {
    const o = await S.call('POST', '/api/orders', orderBody({ payment: 'online' }));
    assert.equal(o.status, 201); assert.match(o.json.payUrl, /^https:\/\/pay\.example\.test\//);
    token = o.json.token;
    const v = (await S.call('GET', '/api/orders/' + token)).json;
    assert.equal(v.status, 'awaiting_payment'); payable = v.payable;
  });
  test('уведомление с чужой подписью отклоняется', async () => {
    assert.equal((await hook(paidEvent(token, payable), 'f'.repeat(64))).status, 400);
    assert.equal((await S.call('GET', '/api/orders/' + token)).json.paid, false);
  });
  test('подписанное, но с другой суммой, валютой, номером платежа или без суммы: заказ не оплачен', async () => {
    for (const bad of [paidEvent(token, payable - 1), paidEvent(token, payable, { currency: 'USD' }), paidEvent(token, payable, { payment_id: 'ext-other' }), paidEvent(token, undefined)]) {
      const r = await hook(bad);
      assert.equal(r.status, 200); assert.equal(r.json.result, 'mismatch');
    }
    assert.equal((await S.call('GET', '/api/orders/' + token)).json.paid, false);
  });
  test('верное уведомление оплачивает заказ, повтор того же уведомления не обрабатывается', async () => {
    const e = paidEvent(token, payable);
    const r = await hook(e);
    assert.equal(r.json.result, 'paid');
    const v = (await S.call('GET', '/api/orders/' + token)).json;
    assert.equal(v.paid, true); assert.equal(v.status, 'new');
    assert.equal((await hook(e)).json.result, 'duplicate');
  });
  test('несовпадения видны владельцу в журнале', async () => {
    const r = await S.call('GET', '/api/admin/audit', undefined, A);
    assert.match(r.text, /pay\.mismatch/);
  });
  test('шоурум: заказ оплачивается так же, только при верной сумме', async () => {
    const d = (await S.call('GET', '/api/admin/shop/products', undefined, A)).json;
    const p = d.products.find(x => x.variants.some(v => v.stock > 0)), v = p.variants.find(x => x.stock > 0);
    const o = await S.call('POST', '/api/shop/orders', { name: 'Дана', phone: '+77051112233', delivery: 'pickup', payment: 'online', consent: true, items: [{ variantId: v.id, qty: 1 }] });
    assert.equal(o.status, 201);
    assert.equal((await hook(paidEvent(o.json.token, p.price + 100))).json.result, 'mismatch');
    assert.equal((await S.call('GET', '/api/shop/orders/' + o.json.token)).json.paid, false);
    assert.equal((await hook(paidEvent(o.json.token, p.price))).json.result, 'paid');
    assert.equal((await S.call('GET', '/api/shop/orders/' + o.json.token)).json.paid, true);
  });
  test('заказ шоурума с оплатой при получении через уведомление не оплачивается', async () => {
    const d = (await S.call('GET', '/api/admin/shop/products', undefined, A)).json;
    const p = d.products.find(x => x.variants.some(v => v.stock > 0)), v = p.variants.find(x => x.stock > 0);
    const o = await S.call('POST', '/api/shop/orders', { name: 'Дана', phone: '+77051112244', delivery: 'pickup', payment: 'cash', consent: true, items: [{ variantId: v.id, qty: 1 }] });
    assert.equal((await hook(paidEvent(o.json.token, p.price))).status, 400);
    assert.equal((await S.call('GET', '/api/shop/orders/' + o.json.token)).json.paid, false);
  });
  test('уведомление о неизвестном заказе отклоняется', async () => {
    assert.equal((await hook(paidEvent('abcdef0123456789', 100))).status, 400);
  });
});
