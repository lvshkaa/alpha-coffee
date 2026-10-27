// Шоурум: каталог, цены и остатки считает сервер, резерв при заказе, возврат на склад при отмене, демо-оплата.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, uniquePhone } = require('./helpers');

let S;
before(async () => { S = await startServer(); });
after(() => S.stop());

const body = (items, extra = {}) => ({ name: 'Дана', phone: uniquePhone(), delivery: 'pickup', payment: 'cash', consent: true, items, ...extra });
async function variantWithStock(min = 1) {
  const cat = (await S.call('GET', '/api/shop/catalog')).json;
  for (const p of cat.products) {
    const d = (await S.call('GET', '/api/shop/products/' + p.id)).json;
    const v = d.variants.find(x => x.stock >= min);
    if (v) return { product: d, variant: v };
  }
  throw new Error('нет товара с остатком ' + min);
}
const stockOf = async (pid, vid) => (await S.call('GET', '/api/shop/products/' + pid)).json.variants.find(v => v.id === vid).stock;

describe('каталог', () => {
  test('разделы и товары с цветами, размерами и наличием', async () => {
    const r = await S.call('GET', '/api/shop/catalog');
    assert.equal(r.status, 200);
    assert.ok(r.json.categories.some(c => c.id === 'pants'));
    assert.ok(r.json.products.length >= 5);
    const p = r.json.products[0];
    assert.ok(p.price > 0 && p.colors.length && p.sizes.length);
    assert.equal(r.json.info.hours, '08:00–20:00'); assert.ok(r.json.info.whatsapp);
  });
  test('карточка товара на казахском', async () => {
    const r = await S.call('GET', '/api/shop/products/1', undefined, { 'x-lang': 'kk' });
    assert.equal(r.status, 200);
    assert.equal(r.json.name, 'Оверсайз жакетті костюм');
    assert.equal(r.json.origin, 'it'); assert.equal(r.json.isNew, true);
    assert.ok(r.json.variants.length > 0);
  });
  test('несуществующий товар: 404', async () => {
    assert.equal((await S.call('GET', '/api/shop/products/99999')).status, 404);
  });
});

describe('заказ в шоуруме', () => {
  test('цену считает сервер, товар резервируется', async () => {
    const { product, variant } = await variantWithStock(2);
    const r = await S.call('POST', '/api/shop/orders', body([{ variantId: variant.id, qty: 2, price: 1 }]));
    assert.equal(r.status, 201);
    const o = (await S.call('GET', '/api/shop/orders/' + r.json.token)).json;
    const gross = product.price * 2, pct = gross >= 100000 ? 5 : 0; // от 100 000 ₸ скидка 5% за чек
    assert.equal(o.total, gross - Math.floor(gross * pct / 100));
    assert.equal(o.discountPct, pct);
    assert.equal(o.status, 'new');
    assert.equal(await stockOf(product.id, variant.id), variant.stock - 2);
  });
  test('больше, чем есть на складе, заказать нельзя', async () => {
    const { product, variant } = await variantWithStock(1);
    const r = await S.call('POST', '/api/shop/orders', body([{ variantId: variant.id, qty: variant.stock + 1 }]));
    assert.equal(r.status, 400);
    assert.match(r.json.error, /осталось/);
    assert.equal(await stockOf(product.id, variant.id), variant.stock, 'остаток не тронут');
  });
  test('без согласия, без адреса доставки и с чужим товаром: отказ', async () => {
    const { variant } = await variantWithStock(1);
    assert.equal((await S.call('POST', '/api/shop/orders', body([{ variantId: variant.id, qty: 1 }], { consent: false }))).status, 400);
    assert.equal((await S.call('POST', '/api/shop/orders', body([{ variantId: variant.id, qty: 1 }], { delivery: 'delivery', address: '' }))).status, 400);
    assert.equal((await S.call('POST', '/api/shop/orders', body([{ variantId: 999999, qty: 1 }]))).status, 400);
  });
  test('онлайн-оплата: ждёт оплаты, после демо-оплаты принят', async () => {
    const { variant } = await variantWithStock(1);
    const r = await S.call('POST', '/api/shop/orders', body([{ variantId: variant.id, qty: 1 }], { payment: 'online' }));
    assert.equal(r.status, 201);
    assert.match(r.json.payUrl, /^\/pay-mock\.html\?t=[a-f0-9]+&kind=shop$/);
    assert.equal((await S.call('GET', '/api/shop/orders/' + r.json.token)).json.status, 'awaiting_payment');
    assert.equal((await S.call('POST', '/api/mock-pay/' + r.json.token)).status, 200);
    const o = (await S.call('GET', '/api/shop/orders/' + r.json.token)).json;
    assert.equal(o.status, 'new'); assert.equal(o.paid, true);
  });
});
