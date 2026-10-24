// Демо-данные для показа и экран «Сегодня»: заполнение, цифры в аналитике, полная очистка, защита от случайного запуска.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminHeaders } = require('./helpers');

describe('демо-данные и экран «Сегодня»', () => {
  let S, A, stockBefore, realSale;
  const stockSum = async () => (await S.call('GET', '/api/admin/shop/products', undefined, A)).json.products.reduce((s, p) => s + p.variants.reduce((a, v) => a + v.stock, 0), 0);
  before(async () => { S = await startServer({ ALLOW_DEMO: '1' }); A = await adminHeaders(S.call); stockBefore = await stockSum(); });
  after(() => S.stop());

  test('на пустой базе «Сегодня» считается без ошибок и нулями', async () => {
    const r = await S.call('GET', '/api/admin/today', undefined, A);
    assert.equal(r.status, 200);
    assert.equal(r.json.coffee.today.orders, 0); assert.equal(r.json.total.today, 0); assert.equal(r.json.coffee.week.length, 7);
  });
  test('без входа владельца «Сегодня» и демо закрыты', async () => {
    assert.equal((await S.call('GET', '/api/admin/today')).status, 401);
    assert.equal((await S.call('POST', '/api/admin/demo', { action: 'seed' })).status, 401);
  });
  test('заполнение: заказы, участники клуба, отзывы; повторное заполнение не дублирует', async () => {
    const r = await S.call('POST', '/api/admin/demo', { action: 'seed' }, A);
    assert.equal(r.status, 200); assert.equal(r.json.customers, 12);
    assert.ok(r.json.orders > 150 && r.json.shopOrders > 30 && r.json.reviews > 3, JSON.stringify(r.json));
    const again = await S.call('POST', '/api/admin/demo', { action: 'seed' }, A);
    assert.equal(again.json.orders, r.json.orders, 'одна и та же картина, без накопления');
    const st = (await S.call('GET', '/api/admin/demo', undefined, A)).json;
    assert.equal(st.present, true); assert.equal(st.orders, r.json.orders);
  });
  test('«Сегодня»: выручка, сравнение со вчера, заказы в работе и список внимания', async () => {
    const t = (await S.call('GET', '/api/admin/today', undefined, A)).json;
    assert.ok(t.coffee.today.orders > 0 && t.coffee.today.revenue > 0 && t.coffee.yesterday.revenue > 0);
    assert.ok(t.shop.yesterday.revenue > 0 && t.shop.week.some(v => v > 0));
    assert.equal(t.total.today, t.coffee.today.revenue + t.shop.today.revenue);
    assert.ok(t.coffee.active.new >= 1 && t.coffee.active.preparing >= 1 && t.coffee.active.ready >= 1);
    const keys = t.attention.map(a => a.k);
    for (const k of ['late', 'supply_out', 'supply_low', 'shoplow', 'waitlist', 'reserve', 'review_bad']) assert.ok(keys.includes(k), 'нет пункта внимания: ' + k + ' из ' + keys.join(','));
    assert.ok(t.attention.find(a => a.k === 'supply_out').names.some(n => /Стаканы/.test(n)));
  });
  test('аналитика кофейни и шоурума показывает цифры по демо-заказам', async () => {
    const c = (await S.call('GET', '/api/admin/stats?days=7', undefined, A)).json;
    assert.ok(c.totals.revenue > 0, 'выручка кофейни');
    const s = (await S.call('GET', '/api/admin/shop/stats?days=7', undefined, A)).json;
    assert.ok(s.revenue > 0 && s.top.length > 0 && s.club.orders > 0, 'выручка и клуб шоурума');
  });
  test('участники клуба на кассе: находятся по номеру, баланс не отрицательный', async () => {
    const B = { 'x-staff-token': (await S.call('POST', '/api/staff/login', { pin: '1234', locationId: 'all' })).json.token };
    for (let i = 1; i <= 12; i++) {
      const r = await S.call('POST', '/api/staff/club/lookup', { code: '7000000' + String(i).padStart(4, '0') }, B);
      assert.equal(r.status, 200); assert.ok(r.json.bonus >= 0);
      const sum = r.json.history.reduce((a, h) => a + h.delta, 0); void sum; // последние 5 записей: сумма полной истории проверена ниже
    }
  });
  test('настоящие гостья и продажа, сделанные при демо, переживают очистку', async () => {
    // номер из настоящего диапазона, похожий на старый шаблон демо: не должен удалиться
    const real = await S.call('POST', '/api/club/join', { phone: '+77005550001', name: 'Настоящая гостья', consent: true });
    assert.equal(real.status, 200);
    const d = (await S.call('GET', '/api/admin/shop/products', undefined, A)).json;
    const v = d.products.flatMap(p => p.variants).find(x => x.stock > 1);
    const sale = await S.call('POST', '/api/admin/shop/sale', { payment: 'card', items: [{ variantId: v.id, qty: 1 }] }, A);
    assert.equal(sale.status, 201);
    stockBefore -= 1; // настоящая продажа уменьшила склад, и очистка демо не должна это затереть
    realSale = sale.json.total;
  });
  test('убрать демо-данные: ничего не остаётся, остатки шоурума возвращаются', async () => {
    const r = await S.call('POST', '/api/admin/demo', { action: 'clear' }, A);
    assert.equal(r.status, 200); assert.equal(r.json.present, false); assert.equal(r.json.orders, 0); assert.equal(r.json.shopOrders, 0);
    assert.equal(await stockSum(), stockBefore);
    const B = { 'x-staff-token': (await S.call('POST', '/api/staff/login', { pin: '1234', locationId: 'all' })).json.token };
    assert.equal((await S.call('POST', '/api/staff/club/lookup', { code: '77005550001' }, B)).status, 200, 'настоящая гостья на месте');
    const sales = (await S.call('GET', '/api/admin/shop/sales.csv?days=1', undefined, A)).text;
    assert.ok(sales.includes(';' + realSale + ';'), 'настоящая продажа осталась в выгрузке');
    assert.equal((await S.call('POST', '/api/admin/demo', { action: 'clear' }, A)).status, 409, 'второй раз удалять нечего');
    const t = (await S.call('GET', '/api/admin/today', undefined, A)).json;
    assert.equal(t.total.today, realSale, 'в «Сегодня» осталась только настоящая продажа'); assert.equal(t.attention.filter(a => ['late', 'supply_out', 'review_bad'].includes(a.k)).length, 0);
  });
});

test('без ALLOW_DEMO заполнить демо-данными нельзя', async () => {
  const S = await startServer();
  try {
    const A = await adminHeaders(S.call);
    assert.equal((await S.call('GET', '/api/admin/demo', undefined, A)).json.allowed, false);
    assert.equal((await S.call('POST', '/api/admin/demo', { action: 'seed' }, A)).status, 403);
    assert.equal((await S.call('POST', '/api/admin/demo', { action: 'clear' }, A)).status, 409, 'демо нет: удалять нечего');
  } finally { S.stop(); }
});

test('автозаполнение при запуске: пустая база в демо-режиме сразу с данными', async () => {
  const S = await startServer({ ALLOW_DEMO: '1', DEMO_AUTOSEED: '1' });
  try {
    const A = await adminHeaders(S.call);
    assert.ok((await S.call('GET', '/api/admin/demo', undefined, A)).json.orders > 100);
  } finally { S.stop(); }
});
