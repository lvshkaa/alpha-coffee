// Автосписание расходников кофейни: напиток «Готов» → стакан, крышка, зерно, молоко уходят из остатка по нормам.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminHeaders, orderBody } = require('./helpers');

let S, A, B;
before(async () => {
  S = await startServer(); A = await adminHeaders(S.call);
  B = { 'x-staff-token': (await S.call('POST', '/api/staff/login', { pin: '1234', locationId: 'alfarabi5' })).json.token };
});
after(() => S.stop());

const LOC = 'alfarabi5';
const stock = async () => (await S.call('GET', '/api/admin/supplies/stock?loc=' + LOC, undefined, A)).json;
const by = async name => (await stock()).find(x => x.name === name);
const status = (tok, s) => S.call('PATCH', '/api/staff/orders/' + tok, { status: s }, B);
async function makeOrder(items) {
  const o = await S.call('POST', '/api/orders', orderBody(items ? { items } : {}));
  assert.equal(o.status, 201); return o.json.token;
}

describe('автосписание расходников', () => {
  let cup, lid;
  test('пересчёт ставит точный остаток, приход прибавляет', async () => {
    cup = await by('Стаканы 0,4'); lid = await by('Крышки');
    assert.ok(cup && lid);
    assert.equal((await S.call('POST', `/api/admin/supplies/${cup.id}/stock`, { locationId: LOC, op: 'count', qty: 50 }, A)).status, 200);
    assert.equal((await S.call('POST', `/api/admin/supplies/${cup.id}/stock`, { locationId: LOC, op: 'in', qty: 50 }, A)).status, 200);
    assert.equal((await S.call('POST', `/api/admin/supplies/${lid.id}/stock`, { locationId: LOC, op: 'count', qty: 100 }, A)).status, 200);
    assert.equal((await by('Стаканы 0,4')).qty, 100);
    assert.equal((await S.call('POST', `/api/admin/supplies/${cup.id}/stock`, { locationId: LOC, op: 'in', qty: -5 }, A)).status, 400);
  });
  test('напиток «Готов» списывает стаканы и крышки один раз, «Выдан» повторно не списывает', async () => {
    const tok = await makeOrder(); // 2 латте 0,4
    assert.equal((await by('Стаканы 0,4')).qty, 100, 'принятый заказ ещё ничего не списал');
    for (const s of ['preparing', 'ready']) assert.equal((await status(tok, s)).status, 200);
    assert.equal((await by('Стаканы 0,4')).qty, 98);
    assert.equal((await by('Крышки')).qty, 98);
    assert.equal((await status(tok, 'done')).status, 200);
    assert.equal((await by('Стаканы 0,4')).qty, 98, 'выдача не списывает второй раз');
  });
  test('если «Готов» пропустили, списывает «Выдан»', async () => {
    const tok = await makeOrder();
    await status(tok, 'preparing'); await status(tok, 'done');
    assert.equal((await by('Стаканы 0,4')).qty, 96);
  });
  test('порог «мало»: при остатке ниже порога уровень становится «мало»', async () => {
    assert.equal((await S.call('PATCH', '/api/admin/supplies/' + cup.id, { lowAt: 95 }, A)).status, 200);
    const tok = await makeOrder(); await status(tok, 'ready');
    const c = await by('Стаканы 0,4');
    assert.equal(c.qty, 94); assert.equal(c.level, 'low');
    const staff = (await S.call('GET', '/api/staff/supplies', undefined, B)).json.items.find(x => x.id === cup.id);
    assert.equal(staff.level, 'low', 'бариста видит то же');
  });
  test('своя норма заменяет расчёт системы; пустая норма = ничего не списывать', async () => {
    const put = await S.call('PUT', '/api/admin/supplies/norms', { itemId: 'latte', variant: 1, rows: [{ supplyId: cup.id, amount: 2 }] }, A);
    assert.equal(put.status, 200); assert.equal(put.json.custom, true);
    const lidsBefore = (await by('Крышки')).qty;
    let tok = await makeOrder(); await status(tok, 'ready');
    assert.equal((await by('Стаканы 0,4')).qty, 90, '2 латте × 2 стакана');
    assert.equal((await by('Крышки')).qty, lidsBefore, 'крышки в своей норме не указаны');
    await S.call('PUT', '/api/admin/supplies/norms', { itemId: 'latte', variant: 1, rows: [] }, A);
    tok = await makeOrder(); await status(tok, 'ready');
    assert.equal((await by('Стаканы 0,4')).qty, 90);
    assert.equal((await S.call('DELETE', '/api/admin/supplies/norms', { itemId: 'latte', variant: 1 }, A)).status, 200);
    const n = (await S.call('GET', '/api/admin/supplies/norms', undefined, A)).json;
    assert.equal(n.items.find(i => i.id === 'latte').variants[1].custom, false, 'вернулись к норме по умолчанию');
  });
  test('отмена после «Готов» расходники не возвращает (напиток уже сделан)', async () => {
    const tok = await makeOrder(); await status(tok, 'ready');
    const q = (await by('Стаканы 0,4')).qty;
    await status(tok, 'cancelled');
    assert.equal((await by('Стаканы 0,4')).qty, q);
  });
  test('аналитика показывает расход за период', async () => {
    const s = (await S.call('GET', '/api/admin/supplies?days=7&loc=' + LOC, undefined, A)).json;
    const u = s.usage.find(x => x.id === cup.id);
    assert.ok(u && u.used >= 10, JSON.stringify(u));
    assert.ok(u.perDay > 0); assert.equal(typeof u.daysLeft, 'number');
  });
  test('нормы и приход меняет только руководство', async () => {
    assert.equal((await S.call('PUT', '/api/admin/supplies/norms', { itemId: 'latte', variant: 1, rows: [] }, B)).status, 401);
    assert.equal((await S.call('POST', `/api/admin/supplies/${cup.id}/stock`, { locationId: LOC, op: 'in', qty: 5 })).status, 401);
    assert.equal((await S.call('PUT', '/api/admin/supplies/norms', { itemId: 'nope', variant: 0, rows: [] }, A)).status, 404);
  });
});
