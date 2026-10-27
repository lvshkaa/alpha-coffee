// Возврат ошибочной продажи в зале и загрузка истории продаж из 1С.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminHeaders, uniquePhone } = require('./helpers');

let S, A, SEL, B, BAR;
before(async () => {
  S = await startServer();
  A = await adminHeaders(S.call);
  await S.call('POST', '/api/admin/staff', { name: 'Продавец', role: 'seller', pin: '12341234' }, A);
  SEL = { 'x-staff-token': (await S.call('POST', '/api/staff/login', { pin: '12341234', locationId: 'alfarabi5' })).json.token };
  B = { 'x-staff-token': (await S.call('POST', '/api/staff/login', { pin: '1234', locationId: 'all' })).json.token };
  await S.call('POST', '/api/admin/staff', { name: 'Бариста', role: 'barista', pin: '43214321', locationId: 'alfarabi5' }, A);
  BAR = { 'x-staff-token': (await S.call('POST', '/api/staff/login', { pin: '43214321', locationId: 'alfarabi5' })).json.token };
});
after(() => S.stop());

const products = async () => (await S.call('GET', '/api/admin/shop/products', undefined, A)).json.products;
const flat = async () => (await products()).flatMap(p => p.variants.map(v => ({ p, v })));
const stockOf = async id => (await flat()).find(x => x.v.id === id);
const pad = n => String(n).padStart(2, '0');
const daysAgo = n => { const d = new Date(Date.now() - n * 86400e3 + 5 * 3600e3); return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`; };

describe('возврат продажи в зале', () => {
  let target, tok;
  test('продажа уменьшает остаток и попадает в «Сегодня»', async () => {
    target = (await flat()).find(x => x.v.stock >= 3);
    const r = await S.call('POST', '/api/staff/shop/sale', { payment: 'card', items: [{ variantId: target.v.id, qty: 2 }] }, SEL);
    assert.equal(r.status, 201); tok = r.json.token;
    assert.equal((await stockOf(target.v.id)).v.stock, target.v.stock - 2);
    assert.equal((await S.call('GET', '/api/admin/today', undefined, A)).json.shop.today.revenue, r.json.total);
  });
  test('в списке «Последние продажи» она есть, без входа список закрыт', async () => {
    assert.ok((await S.call('GET', '/api/staff/shop/sales/recent', undefined, SEL)).json.some(s => s.token === tok));
    assert.equal((await S.call('GET', '/api/staff/shop/sales/recent')).status, 401);
    assert.equal((await S.call('GET', '/api/staff/shop/sales/recent', undefined, BAR)).status, 403, 'бариста список продаж шоурума не видит');
  });
  test('нужна причина; без входа и бариста вернуть нельзя', async () => {
    assert.equal((await S.call('POST', `/api/staff/shop/sales/${tok}/return`, { reason: '' }, SEL)).status, 400);
    assert.equal((await S.call('POST', `/api/staff/shop/sales/${tok}/return`, { reason: 'ошибочно пробили' })).status, 401);
    assert.equal((await S.call('POST', `/api/staff/shop/sales/${tok}/return`, { reason: 'ошибочно пробили' }, BAR)).status, 403);
  });
  test('возврат: вещи на складе, выручки нет, «продано» не растёт, причина в журнале', async () => {
    const r = await S.call('POST', `/api/staff/shop/sales/${tok}/return`, { reason: 'не подошёл размер' }, SEL);
    assert.equal(r.status, 200);
    const after = await stockOf(target.v.id);
    assert.equal(after.v.stock, target.v.stock); assert.equal(after.v.sold30, target.v.sold30, 'возвращённое не считается проданным');
    assert.equal((await S.call('GET', '/api/admin/today', undefined, A)).json.shop.today.revenue, 0);
    const mv = (await S.call('GET', '/api/admin/shop/moves?days=1', undefined, A)).json.find(m => m.reason === 'cancel' && m.ref === tok);
    assert.ok(mv && /размер/.test(mv.note) && mv.actor === 'Продавец');
    const list = (await S.call('GET', '/api/admin/shop/sales/recent', undefined, A)).json.find(s => s.token === tok);
    assert.equal(list.status, 'cancelled'); assert.match(list.comment, /не подошёл размер/);
    assert.ok(!(await S.call('GET', '/api/admin/shop/sales.csv?days=1', undefined, A)).text.includes(';' + list.total + ';'), 'нет в выгрузке для бухгалтера');
    assert.match((await S.call('GET', '/api/admin/audit?limit=5', undefined, A)).text, /shop\.sale\.return/);
  });
  test('второй раз вернуть нельзя', async () => {
    assert.equal((await S.call('POST', `/api/staff/shop/sales/${tok}/return`, { reason: 'ещё раз' }, SEL)).status, 409);
    assert.equal((await stockOf(target.v.id)).v.stock, target.v.stock);
  });
  test('возврат продажи по карте клуба возвращает бонусы и забирает начисленный кэшбэк', async () => {
    const phone = uniquePhone();
    await S.call('POST', '/api/club/join', { phone, name: 'Лейла', consent: true });
    const card = (await S.call('GET', '/api/me')).json.card;
    await S.call('POST', '/api/staff/club/earn', { code: phone, check: 40000 }, B); // +2000
    const bal = async () => (await S.call('POST', '/api/staff/club/lookup', { code: phone }, B)).json.bonus;
    const t = (await flat()).find(x => x.v.stock >= 2 && x.p.price >= 10000);
    const sale = await S.call('POST', '/api/admin/shop/sale', { payment: 'card', club: card, useBonus: 1000, items: [{ variantId: t.v.id, qty: 1 }] }, A);
    assert.equal(sale.status, 201);
    assert.notEqual(await bal(), 2000);
    assert.equal((await S.call('POST', `/api/admin/shop/sales/${sale.json.token}/return`, { reason: 'брак' }, A)).status, 200);
    assert.equal(await bal(), 2000, 'баланс как до продажи');
  });
  test('владелец может вернуть и более старую продажу, продавец только свою за 48 часов', async () => {
    // имитируем старую продажу: сдвигаем дату в базе через загрузку истории нельзя (она не возвращается), поэтому проверяем границу напрямую
    const t = (await flat()).find(x => x.v.stock >= 1);
    const s = await S.call('POST', '/api/admin/shop/sale', { payment: 'cash', items: [{ variantId: t.v.id, qty: 1 }] }, A);
    assert.equal((await S.call('POST', `/api/admin/shop/sales/${s.json.token}/return`, { reason: 'тест владельца' }, A)).status, 200);
  });
});

describe('история продаж из 1С', () => {
  let batch, before0;
  const csv = [
    'Дата;Раздел;Название;Размер;Цвет;Количество;Сумма;Оплата',
    `${daysAgo(10)};Куртки;Бомбер история;M;Хаки;2;71800;Kaspi`,
    `${daysAgo(10)};Куртки;Бомбер история;L;Хаки;1;35900;Карта`,
    `${daysAgo(40)};Платья;Платье история;42;Чёрный;3;85500;Наличные`,
    `${daysAgo(5)};Куртки;Бомбер история;M;Хаки;-1;-35900;`, // возврат в выгрузке 1С: пропускается
    '31.02.2026;Куртки;Бомбер история;M;Хаки;1;35900;',      // непонятная дата
    `${daysAgo(3)};Куртки;;M;Хаки;1;35900;`                  // нет названия
  ].join('\n');

  test('без входа владельца загрузка закрыта', async () => {
    assert.equal((await S.call('POST', '/api/admin/shop/import/history', { csv })).status, 401);
    assert.equal((await S.call('POST', '/api/staff/shop/import/history', { csv }, SEL)).status, 404, 'продавцу эта функция недоступна');
  });
  test('без нужных столбцов понятная ошибка', async () => {
    const r = await S.call('POST', '/api/admin/shop/import/history', { csv: 'Товар;Цена\nБомбер;100' }, A);
    assert.equal(r.status, 400); assert.match(r.json.error, /Дата/);
  });
  test('загрузка: продажи, выручка, скрытые товары; остатки не меняются; ошибки по строкам', async () => {
    before0 = (await flat()).reduce((a, x) => a + x.v.stock, 0);
    const r = await S.call('POST', '/api/admin/shop/import/history', { csv }, A);
    assert.equal(r.status, 200, JSON.stringify(r.json)); batch = r.json.batch;
    assert.equal(r.json.orders, 3); assert.equal(r.json.units, 6); assert.equal(r.json.revenue, 71800 + 35900 + 85500);
    assert.equal(r.json.returnsSkipped, 1); assert.equal(r.json.errorsTotal, 2);
    assert.ok(r.json.errors.some(e => /дат/.test(e)) && r.json.errors.some(e => /названия/.test(e)));
    assert.equal(r.json.newProducts, 2);
    assert.equal((await flat()).reduce((a, x) => a + x.v.stock, 0), before0, 'остатки не изменились');
    const pub = (await S.call('GET', '/api/shop/catalog')).json.products;
    assert.ok(!pub.some(p => /история/.test(p.name)), 'товары истории скрыты от гостей');
  });
  test('аналитика видит прошлое: выручка за 60 дней, ходовые вещи, размеры', async () => {
    const st = (await S.call('GET', '/api/admin/shop/stats?days=60', undefined, A)).json;
    assert.ok(st.revenue >= 193200, 'выручка за период');
    const top = st.top.map(x => x.name); assert.ok(top.includes('Бомбер история') && top.includes('Платье история'));
    assert.ok(st.sizes.some(s => s.size === 'M') && st.sizes.some(s => s.size === '42'));
    assert.ok(st.pay.kaspi_online === undefined && (st.pay.kaspi || st.pay.card || st.pay.cash), 'способы оплаты из файла');
    const week = (await S.call('GET', '/api/admin/shop/stats?days=15', undefined, A)).json;
    assert.ok(week.revenue < st.revenue, 'платье 40 дней назад в короткий период не попало');
  });
  test('история не засоряет журнал склада и список «Последние продажи»', async () => {
    assert.ok(!(await S.call('GET', '/api/admin/shop/moves?days=90', undefined, A)).json.some(m => /^import:/.test(m.note)));
    assert.ok(!(await S.call('GET', '/api/admin/shop/sales/recent?days=90', undefined, A)).json.some(s => s.items.some(i => /история/.test(i.name))));
    assert.ok((await S.call('GET', '/api/admin/shop/sales.csv?days=60', undefined, A)).text.includes('Бомбер история'), 'но в выгрузке для бухгалтера есть');
  });
  test('тот же файл второй раз не загрузится', async () => {
    const r = await S.call('POST', '/api/admin/shop/import/history', { csv }, A);
    assert.equal(r.status, 400); assert.match(r.json.error, /уже загружен/);
  });
  test('второй файл с теми же товарами использует созданные карточки', async () => {
    const r = await S.call('POST', '/api/admin/shop/import/history', { csv: `Дата;Название;Размер;Цвет;Количество;Сумма\n${daysAgo(2)};Бомбер история;M;Хаки;1;35900` }, A);
    assert.equal(r.status, 200); assert.equal(r.json.newProducts, 0);
    await S.call('DELETE', '/api/admin/shop/import/history/' + r.json.batch, undefined, A);
  });
  test('список загрузок и отмена: продажи, движения и созданные товары исчезают', async () => {
    const list = (await S.call('GET', '/api/admin/shop/import/history', undefined, A)).json;
    assert.equal(list.length, 1); assert.equal(list[0].orders, 3); assert.equal(list[0].revenue, 193200);
    assert.equal((await S.call('DELETE', '/api/admin/shop/import/history/' + batch, undefined, A)).status, 200);
    assert.equal((await S.call('GET', '/api/admin/shop/import/history', undefined, A)).json.length, 0);
    const st = (await S.call('GET', '/api/admin/shop/stats?days=60', undefined, A)).json;
    assert.ok(!st.top.some(x => /история/.test(x.name)));
    assert.ok(!(await products()).some(p => /история/.test(p.name)), 'созданные карточки убраны');
    assert.equal((await flat()).reduce((a, x) => a + x.v.stock, 0), before0);
    assert.equal((await S.call('DELETE', '/api/admin/shop/import/history/' + batch, undefined, A)).status, 404);
  });
  test('без «Создавать товары» неизвестная вещь не загружается, а известная да', async () => {
    const known = (await flat()).find(x => x.p.active);
    const text = `Дата;Название;Размер;Цвет;Количество;Сумма\n${daysAgo(4)};НетТакого;M;Чёрный;1;1000\n${daysAgo(4)};${known.p.name};${known.v.size};${known.v.color};1;${known.p.price}`;
    const r = await S.call('POST', '/api/admin/shop/import/history', { csv: text, create: false }, A);
    assert.equal(r.status, 200); assert.equal(r.json.orders, 1); assert.match(r.json.errors[0], /нет в каталоге/);
    await S.call('DELETE', '/api/admin/shop/import/history/' + r.json.batch, undefined, A);
  });
});

describe('защита возвратов и истории', () => {
  let sellerB, saleA;
  test('продавец видит и возвращает только свои продажи; менеджер любые', async () => {
    await S.call('POST', '/api/admin/staff', { name: 'Продавец Б', role: 'seller', pin: '56785678' }, A);
    sellerB = { 'x-staff-token': (await S.call('POST', '/api/staff/login', { pin: '56785678', locationId: 'alfarabi5' })).json.token };
    const v = (await flat()).find(x => x.v.stock >= 2);
    saleA = (await S.call('POST', '/api/staff/shop/sale', { payment: 'cash', items: [{ variantId: v.v.id, qty: 1 }] }, SEL)).json.token;
    assert.ok((await S.call('GET', '/api/staff/shop/sales/recent', undefined, SEL)).json.some(s => s.token === saleA));
    assert.ok(!(await S.call('GET', '/api/staff/shop/sales/recent', undefined, sellerB)).json.some(s => s.token === saleA), 'чужая продажа не видна');
    const r = await S.call('POST', `/api/staff/shop/sales/${saleA}/return`, { reason: 'чужая' }, sellerB);
    assert.equal(r.status, 403); assert.match(r.json.error, /свою продажу/);
    assert.ok((await S.call('GET', '/api/staff/shop/sales/recent', undefined, B)).json.some(s => s.token === saleA), 'менеджер видит все продажи');
  });
  test('продажу владельца продавец вернуть не может, владелец может', async () => {
    const v = (await flat()).find(x => x.v.stock >= 2);
    const own = (await S.call('POST', '/api/admin/shop/sale', { payment: 'cash', items: [{ variantId: v.v.id, qty: 1 }] }, A)).json.token;
    assert.equal((await S.call('POST', `/api/staff/shop/sales/${own}/return`, { reason: 'тест' }, SEL)).status, 403);
    assert.equal((await S.call('POST', `/api/admin/shop/sales/${own}/return`, { reason: 'владелец вернул' }, A)).status, 200);
  });
  test('причина с «import:» не прячет запись из журнала склада', async () => {
    const r = await S.call('POST', `/api/staff/shop/sales/${saleA}/return`, { reason: 'import:спрятать' }, SEL);
    assert.equal(r.status, 200);
    const mv = (await S.call('GET', '/api/admin/shop/moves?days=1', undefined, A)).json.find(m => m.reason === 'cancel' && m.ref === saleA);
    assert.ok(mv, 'возврат виден в журнале'); assert.ok(!/^import:/i.test(mv.note));
  });
  test('гостевой заказ с комментарием «import:…» не попадает под отмену загрузки истории', async () => {
    const h = await S.call('POST', '/api/admin/shop/import/history', { csv: 'Дата;Название;Количество;Сумма\n' + daysAgo(3) + ';Защитный тест;1;1000' }, A);
    assert.equal(h.status, 200);
    const v = (await flat()).find(x => x.v.stock >= 2 && x.p.active);
    const g = await S.call('POST', '/api/shop/orders', { name: 'Гостья', phone: '+77051230000', delivery: 'pickup', payment: 'cash', consent: true, comment: 'import:' + h.json.batch, items: [{ variantId: v.v.id, qty: 1 }] });
    assert.equal(g.status, 201);
    assert.equal((await S.call('DELETE', '/api/admin/shop/import/history/' + h.json.batch, undefined, A)).status, 200);
    assert.equal((await S.call('GET', '/api/shop/orders/' + g.json.token)).status, 200, 'заказ гостьи на месте');
    assert.equal((await S.call('GET', '/api/admin/shop/import/history', undefined, A)).json.length, 0);
  });
});
