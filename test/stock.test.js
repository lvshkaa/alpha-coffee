// Расходники кофейни (стоп-лист «что заканчивается») и склад шоурума в кабинете владельца.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminHeaders } = require('./helpers');

let S, A, B;
before(async () => {
  S = await startServer(); A = await adminHeaders(S.call);
  const L = await S.call('POST', '/api/staff/login', { pin: '1234', locationId: 'alfarabi5' });
  B = { 'x-staff-token': L.json.token };
});
after(() => S.stop());

describe('расходники', () => {
  test('бариста видит список, отмечает «закончилось», добавляет свою позицию', async () => {
    const l = await S.call('GET', '/api/staff/supplies', undefined, B);
    assert.equal(l.status, 200); assert.equal(l.json.locationId, 'alfarabi5');
    const cups = l.json.items.find(i => i.name === 'Стаканы 0,4');
    assert.equal(cups.level, 'ok');
    assert.equal((await S.call('POST', '/api/staff/supplies/' + cups.id, { level: 'out' }, B)).status, 200);
    assert.equal((await S.call('POST', '/api/staff/supplies/' + cups.id, { level: 'bad' }, B)).status, 400);
    const add = await S.call('POST', '/api/staff/supplies', { name: 'Шоколадная крошка', unit: 'кг' }, B);
    assert.equal(add.status, 201);
    assert.equal((await S.call('POST', '/api/staff/supplies/' + add.json.id, { level: 'low', qty: 0.5 }, B)).status, 200);
    const again = (await S.call('GET', '/api/staff/supplies', undefined, B)).json.items;
    assert.equal(again.find(i => i.id === cups.id).level, 'out');
    assert.equal(again.find(i => i.id === add.json.id).qty, 0.5);
  });
  test('аналитика владельца: что закончилось сейчас и сколько раз за период', async () => {
    const s = await S.call('GET', '/api/admin/supplies?days=7', undefined, A);
    assert.equal(s.status, 200);
    assert.ok(s.json.now.some(r => r.name === 'Стаканы 0,4' && r.level === 'out'));
    assert.equal(s.json.often.find(r => r.name === 'Стаканы 0,4').outs, 1);
  });
  test('без входа расходники недоступны', async () => {
    assert.equal((await S.call('GET', '/api/staff/supplies')).status, 401);
    assert.equal((await S.call('GET', '/api/admin/supplies')).status, 401);
  });
});

describe('склад шоурума', () => {
  let pid, vid;
  test('новый товар с вариантами, приход и инвентаризация', async () => {
    const c = await S.call('POST', '/api/admin/shop/products', { category: 'knit', name: 'Тестовая футболка', price: 9900, variants: [{ size: 'M', color: 'Белый', hex: '#ffffff' }] }, A);
    assert.equal(c.status, 201); pid = c.json.id;
    const list = (await S.call('GET', '/api/admin/shop/products', undefined, A)).json;
    vid = list.products.find(p => p.id === pid).variants[0].id;
    assert.equal((await S.call('POST', '/api/admin/shop/stock', { variantId: vid, reason: 'receive', qty: 5 }, A)).json.stock, 5);
    assert.equal((await S.call('POST', '/api/admin/shop/stock', { variantId: vid, reason: 'writeoff', qty: 9 }, A)).status, 400, 'нельзя списать больше, чем есть');
    assert.equal((await S.call('POST', '/api/admin/shop/stock', { variantId: vid, reason: 'count', qty: 4 }, A)).json.stock, 4);
    const mv = (await S.call('GET', '/api/admin/shop/moves?days=1', undefined, A)).json;
    assert.ok(mv.some(m => m.reason === 'count' && m.delta === -1));
  });
  test('продажа в зале списывает остаток, цену выше каталога поставить нельзя', async () => {
    assert.equal((await S.call('POST', '/api/admin/shop/sale', { payment: 'kaspi', items: [{ variantId: vid, qty: 1, unit: 99999 }] }, A)).status, 400);
    const r = await S.call('POST', '/api/admin/shop/sale', { payment: 'kaspi', items: [{ variantId: vid, qty: 2, unit: 9000 }] }, A);
    assert.equal(r.status, 201); assert.equal(r.json.total, 18000);
    const v = (await S.call('GET', '/api/shop/products/' + pid)).json.variants[0];
    assert.equal(v.stock, 2);
  });
  test('онлайн-заказ: владелец ведёт статусы, отмена возвращает товар', async () => {
    const o = await S.call('POST', '/api/shop/orders', { name: 'Ана', phone: '+77011112233', payment: 'cash', consent: true, items: [{ variantId: vid, qty: 1 }] });
    assert.equal(o.status, 201);
    const act = (await S.call('GET', '/api/admin/shop/orders?filter=active', undefined, A)).json;
    assert.ok(act.some(x => x.token === o.json.token));
    assert.equal((await S.call('PATCH', '/api/admin/shop/orders/' + o.json.token, { status: 'packing' }, A)).status, 200);
    assert.equal((await S.call('PATCH', '/api/admin/shop/orders/' + o.json.token, { status: 'cancelled' }, A)).status, 200);
    assert.equal((await S.call('GET', '/api/shop/products/' + pid)).json.variants[0].stock, 2);
  });
  test('фото: принимаем только картинки', async () => {
    assert.equal((await S.call('POST', `/api/admin/shop/products/${pid}/photos`, { mime: 'image/png', data: Buffer.from('<script>alert(1)</script>'.repeat(10)).toString('base64') }, A)).status, 400);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200)]);
    const r = await S.call('POST', `/api/admin/shop/products/${pid}/photos`, { mime: 'image/png', data: png.toString('base64') }, A);
    assert.equal(r.status, 201);
    const got = await fetch(S.base + '/api/shop/photos/' + r.json.id);
    assert.equal(got.headers.get('content-type'), 'image/png');
  });
  test('импорт из 1С (CSV) и выгрузка остатков без формул Excel', async () => {
    const csv = 'Раздел;Название;Размер;Цвет;Цена;Остаток\nКуртки;Бомбер;M;Хаки;35900;3\nКуртки;Бомбер;L;Хаки;35900;1\nАксессуары;=HYPERLINK("x");;;1000;2';
    const r = await S.call('POST', '/api/admin/shop/import', { csv }, A);
    assert.equal(r.status, 200); assert.equal(r.json.variants, 3); assert.equal(r.json.counted, 3);
    const out = await S.call('GET', '/api/admin/shop/stock.csv', undefined, A);
    assert.match(out.text, /Бомбер;M;Хаки;35900;3/);
    assert.match(out.text, /'=HYPERLINK/);
  });
  test('импорт: строки, скопированные из Excel (табуляция), без заголовков, пустой остаток не обнуляет', async () => {
    const r = await S.call('POST', '/api/admin/shop/import', { csv: 'Куртки\tБомбер\tM\tХаки\t36900\t\nКуртки\tБомбер\tS\tХаки\t36900\t4' }, A);
    assert.equal(r.status, 200); assert.equal(r.json.variants, 1); assert.equal(r.json.counted, 1);
    const out = (await S.call('GET', '/api/admin/shop/stock.csv', undefined, A)).text;
    assert.match(out, /Бомбер;M;Хаки;36900;3/, 'цена обновилась, остаток M остался 3');
    assert.match(out, /Бомбер;S;Хаки;36900;4/);
  });
  test('без входа владельца склад закрыт', async () => {
    assert.equal((await S.call('GET', '/api/admin/shop/products')).status, 401);
    assert.equal((await S.call('POST', '/api/admin/shop/stock', { variantId: 1, reason: 'receive', qty: 100 })).status, 401);
  });
});

describe('экран продавца шоурума', () => {
  let SEL;
  test('владелец заводит продавца, тот входит по личному PIN', async () => {
    const c = await S.call('POST', '/api/admin/staff', { name: 'Алия', role: 'seller', pin: '55667788' }, A);
    assert.equal(c.status, 201);
    const L = await S.call('POST', '/api/staff/login', { pin: '55667788', locationId: 'alfarabi5' });
    assert.equal(L.status, 200); assert.equal(L.json.staff.role, 'seller');
    SEL = { 'x-staff-token': L.json.token };
  });
  test('продавец видит заказы шоурума и ведёт статусы, продаёт в зале', async () => {
    const pr = (await S.call('GET', '/api/staff/shop/products', undefined, SEL)).json;
    const v = pr.products.flatMap(p => p.variants).find(x => x.stock > 0);
    assert.equal(v.sold30, undefined, 'продажи за период продавцу не отдаём');
    const o = await S.call('POST', '/api/shop/orders', { name: 'Ана', phone: '+77013334455', payment: 'cash', consent: true, comment: 'позвоните', items: [{ variantId: v.id, qty: 1 }] });
    const list = (await S.call('GET', '/api/staff/shop/orders', undefined, SEL)).json;
    assert.ok(list.some(x => x.token === o.json.token && x.comment === 'позвоните'));
    assert.equal((await S.call('PATCH', '/api/staff/shop/orders/' + o.json.token, { status: 'packing' }, SEL)).status, 200);
    assert.equal((await S.call('POST', '/api/staff/shop/sale', { payment: 'cash', items: [{ variantId: v.id, qty: 1 }] }, SEL)).status, 201);
  });
  test('продавцу закрыты аналитика, склад, кофейня и расходники', async () => {
    assert.equal((await S.call('GET', '/api/admin/stats?days=7', undefined, SEL)).status, 401);
    assert.equal((await S.call('GET', '/api/admin/shop/products', undefined, SEL)).status, 401);
    assert.equal((await S.call('GET', '/api/staff/orders', undefined, SEL)).status, 403);
    assert.equal((await S.call('GET', '/api/staff/supplies', undefined, SEL)).status, 403);
  });
  test('бариста не видит заказы шоурума, менеджер видит', async () => {
    await S.call('POST', '/api/admin/staff', { name: 'Ерлан', role: 'barista', pin: '11223344' }, A);
    const L = await S.call('POST', '/api/staff/login', { pin: '11223344', locationId: 'alfarabi5' });
    assert.equal((await S.call('GET', '/api/staff/shop/orders', undefined, { 'x-staff-token': L.json.token })).status, 403);
    assert.equal((await S.call('GET', '/api/staff/shop/orders', undefined, B)).status, 200);
  });
});

describe('аналитика шоурума, лист ожидания, бронь', () => {
  test('бронь на примерку: без оплаты, только самовывоз, срок 24 часа', async () => {
    const pr = (await S.call('GET', '/api/admin/shop/products', undefined, A)).json;
    const v = pr.products.flatMap(p => p.variants).find(x => x.stock > 0);
    const r = await S.call('POST', '/api/shop/orders', { name: 'Ана', phone: '+77015556677', delivery: 'pickup', payment: 'reserve', consent: true, items: [{ variantId: v.id, qty: 1 }] });
    assert.equal(r.status, 201); assert.equal(r.json.payUrl, undefined);
    const o = (await S.call('GET', '/api/shop/orders/' + r.json.token)).json;
    assert.equal(o.payment, 'reserve'); assert.equal(o.status, 'new');
    assert.ok(o.reserveUntil - Date.now() > 23 * 3600e3 && o.reserveUntil - Date.now() <= 24 * 3600e3);
    const d = await S.call('POST', '/api/shop/orders', { name: 'Ана', phone: '+77015556678', delivery: 'delivery', address: 'Абая 45', payment: 'reserve', consent: true, items: [{ variantId: v.id, qty: 1 }] });
    assert.equal((await S.call('GET', '/api/shop/orders/' + d.json.token)).json.payment, 'cash', 'при доставке брони нет');
  });
  test('лист ожидания: заявка видна владельцу и продавцу, «сообщили» убирает её', async () => {
    const pr = (await S.call('GET', '/api/admin/shop/products', undefined, A)).json;
    const v = pr.products.flatMap(p => p.variants)[0];
    assert.equal((await S.call('POST', '/api/shop/waitlist', { variantId: v.id, phone: '+77011234567', consent: false })).status, 400);
    assert.equal((await S.call('POST', '/api/shop/waitlist', { variantId: v.id, name: 'Дина', phone: '+77011234567', consent: true })).status, 201);
    const w = (await S.call('GET', '/api/admin/shop/waitlist', undefined, A)).json;
    const row = w.find(x => x.phone === '+77011234567');
    assert.ok(row && row.name === 'Дина');
    assert.equal((await S.call('POST', '/api/admin/shop/waitlist/' + row.id, {}, A)).status, 200);
    assert.ok(!(await S.call('GET', '/api/admin/shop/waitlist', undefined, A)).json.some(x => x.id === row.id));
  });
  test('аналитика: выручка из оплаченных и выданных, топ, оплата, разделы', async () => {
    const s = (await S.call('GET', '/api/admin/shop/stats?days=7', undefined, A)).json;
    assert.ok(s.revenue > 0 && s.orders > 0 && s.avg > 0);
    assert.ok(s.top.length && s.pay.kaspi && s.categories.length && s.byDay.length === 7);
    assert.ok(s.pending.reserves >= 1, 'бронь считается «в работе», а не выручкой');
    assert.equal((await S.call('GET', '/api/admin/shop/stats')).status, 401);
  });
});
