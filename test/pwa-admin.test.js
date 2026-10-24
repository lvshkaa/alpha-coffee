// Кабинет руководителя можно добавить на главный экран телефона: манифест, иконки и ссылки на странице.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let S;
before(async () => { S = await startServer(); });
after(() => S.stop());

test('манифест кабинета: отдельное приложение с правильным адресом и значками', async () => {
  const r = await fetch(S.base + '/admin.webmanifest');
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /manifest\+json/);
  const m = await r.json();
  assert.equal(m.display, 'standalone'); assert.equal(m.start_url.split('?')[0], '/admin.html'); assert.equal(m.scope, '/admin.html');
  assert.notEqual(m.id, '/', 'не путать с приложением для гостей');
  for (const i of m.icons) assert.equal((await fetch(S.base + i.src)).status, 200, i.src);
});
test('страница кабинета ссылается на манифест и значок для iPhone, скрипт установки отдаётся', async () => {
  const html = await (await fetch(S.base + '/admin.html')).text();
  assert.match(html, /rel="manifest" href="\/admin\.webmanifest"/);
  assert.match(html, /apple-touch-icon/); assert.match(html, /admin-install\.js/);
  assert.equal((await fetch(S.base + '/admin-install.js')).status, 200);
});
test('кабинет не кэшируется service worker: страницы и данные всегда из сети', async () => {
  const sw = await (await fetch(S.base + '/sw.js')).text();
  assert.ok(sw.includes('BYPASS') && sw.includes('admin'), 'кабинет в списке страниц только из сети');
});
