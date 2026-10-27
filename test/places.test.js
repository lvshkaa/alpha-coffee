// Точки кофейни: руководитель добавляет новую, «Скоро открытие» не принимает заказы, после открытия принимает.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminHeaders, orderBody } = require('./helpers');

let S, A;
before(async () => { S = await startServer(); A = await adminHeaders(S.call); });
after(() => S.stop());

describe('точки кофейни', () => {
  let id;
  const NEW = { address: 'Ул. Абая 12', sub: 'ТРЦ, 1 этаж', open: '09:00', close: '21:00', link2gis: 'https://go.2gis.com/abc123', soon: 'в декабре' };
  test('без входа владельца добавить точку нельзя', async () => {
    assert.equal((await S.call('POST', '/api/admin/places', NEW)).status, 401);
  });
  test('проверка полей: адрес, время, ссылка только на 2GIS', async () => {
    assert.equal((await S.call('POST', '/api/admin/places', { ...NEW, address: '' }, A)).status, 400);
    assert.equal((await S.call('POST', '/api/admin/places', { ...NEW, open: '9' }, A)).status, 400);
    assert.equal((await S.call('POST', '/api/admin/places', { ...NEW, open: '22:00', close: '08:00' }, A)).status, 400);
    for (const bad of ['https://evil.example/2gis.kz', 'http://2gis.kz/x', 'javascript:alert(1)', 'https://2gis.kz.evil.com/']) {
      const r = await S.call('POST', '/api/admin/places', { ...NEW, link2gis: bad }, A);
      assert.equal(r.status, 400, bad); assert.match(r.json.error, /2GIS/);
    }
  });
  test('новая точка появляется на сайте как «Скоро открытие»', async () => {
    const r = await S.call('POST', '/api/admin/places', NEW, A);
    assert.equal(r.status, 201); id = r.json.id;
    assert.equal(r.json.status, 'soon'); assert.equal(r.json.link2gis, 'https://go.2gis.com/abc123');
    const l = (await S.call('GET', '/api/locations')).json.find(x => x.id === id);
    assert.ok(l); assert.equal(l.status, 'soon'); assert.equal(l.soon, 'в декабре');
  });
  test('пока точка не открыта, заказ на неё не принимается', async () => {
    const o = await S.call('POST', '/api/orders', orderBody({ locationId: id }));
    assert.equal(o.status, 400); assert.match(o.json.error, /ещё не открылась/);
  });
  test('удалить работающую или основную точку нельзя', async () => {
    assert.equal((await S.call('DELETE', '/api/admin/places/alfarabi5', {}, A)).status, 400);
  });
  test('«Открыть точку»: заказы принимаются, точка видна в аналитике и у бариста', async () => {
    const r = await S.call('PATCH', '/api/admin/places/' + id, { status: 'open' }, A);
    assert.equal(r.status, 200); assert.equal(r.json.status, 'open');
    const o = await S.call('POST', '/api/orders', orderBody({ locationId: id }));
    assert.equal(o.status, 201);
    assert.equal((await S.call('GET', '/api/admin/stats?days=1&loc=' + id, undefined, A)).json.totals.orders, 1);
    const c = await S.call('POST', '/api/admin/staff', { name: 'Бариста Абая', role: 'barista', pin: '24681357', locationId: id }, A);
    assert.equal(c.status, 201);
    const L = await S.call('POST', '/api/staff/login', { pin: '24681357', locationId: id });
    assert.equal(L.status, 200); assert.equal(L.json.shift.locationId, id);
    assert.equal((await S.call('DELETE', '/api/admin/places/' + id, {}, A)).status, 400, 'с заказами удалить нельзя');
  });
  test('у основной точки можно указать свою ссылку 2GIS', async () => {
    const r = await S.call('PATCH', '/api/admin/places/alfarabi5', { link2gis: 'https://2gis.kz/petropavlovsk/firm/123' }, A);
    assert.equal(r.status, 200);
    assert.equal((await S.call('GET', '/api/locations')).json.find(x => x.id === 'alfarabi5').link2gis, 'https://2gis.kz/petropavlovsk/firm/123');
  });
  test('неоткрытую точку без заказов можно удалить', async () => {
    const r = await S.call('POST', '/api/admin/places', { ...NEW, address: 'Ул. Тестовая 1' }, A);
    assert.equal((await S.call('DELETE', '/api/admin/places/' + r.json.id, {}, A)).status, 200);
    assert.ok(!(await S.call('GET', '/api/locations')).json.some(x => x.id === r.json.id));
  });
});

test('добавленная точка сохраняется после перезапуска сервера', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alpha-places-'));
  try {
    const s1 = await startServer({ DATA_DIR: dir });
    const A1 = await adminHeaders(s1.call);
    const r = await s1.call('POST', '/api/admin/places', { address: 'Ул. Новая 5', open: '08:00', close: '20:00', status: 'open' }, A1);
    assert.equal(r.status, 201);
    s1.stop(); await new Promise(res => setTimeout(res, 400));
    const s2 = await startServer({ DATA_DIR: dir });
    try {
      const l = (await s2.call('GET', '/api/locations')).json.find(x => x.id === r.json.id);
      assert.ok(l, 'точка на месте'); assert.equal(l.status, 'open'); assert.equal(l.address, 'Ул. Новая 5');
      assert.equal((await s2.call('POST', '/api/orders', orderBody({ locationId: r.json.id }))).status, 201);
    } finally { s2.stop(); }
  } finally { await new Promise(res => setTimeout(res, 300)); fs.rmSync(dir, { recursive: true, force: true }); }
});
