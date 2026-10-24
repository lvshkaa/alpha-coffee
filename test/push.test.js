// Push и приложение: шифрование Web Push, подписки, рассылки, доступ из приложения (CORS), вход по токену.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const webpush = require('../lib/webpush');
const { startServer, adminHeaders, orderBody } = require('./helpers');

// «телефон»: ключи получателя и расшифровка так, как это делает браузер (RFC 8291)
function receiver() {
  const ecdh = crypto.createECDH('prime256v1');
  const pub = ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, keys: { p256dh: pub.toString('base64url'), auth: auth.toString('base64url') } };
}
function decrypt(body, r) {
  const salt = body.subarray(0, 16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const uaPublic = Buffer.from(r.keys.p256dh, 'base64url'), auth = Buffer.from(r.keys.auth, 'base64url');
  const shared = r.ecdh.computeSecret(asPublic);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(-16));
  const plain = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, 'метка последней записи');
  return plain.subarray(0, -1).toString('utf8');
}
const FCM = 'https://fcm.googleapis.com/fcm/send/';
const subBody = (extra = {}) => ({ endpoint: FCM + crypto.randomBytes(12).toString('hex'), keys: receiver().keys, lang: 'ru', ...extra });

describe('шифрование и подпись Web Push', () => {
  test('сообщение расшифровывается ключами получателя', () => {
    const r = receiver();
    const msg = JSON.stringify({ title: 'Заказ №7 готов', body: 'Әл-Фараби 5' });
    assert.equal(decrypt(webpush.encrypt(msg, r.keys), r), msg);
  });
  test('подпись VAPID проверяется открытым ключом', () => {
    const k = webpush.generateVapid();
    const vapid = { publicKey: k.publicKey, key: webpush.vapidKeyObject(k.publicKey, k.privateKey), subject: 'mailto:test@example.com' };
    const h = webpush.vapidHeader(FCM + 'abc', vapid);
    const [, jwt, key] = h.match(/^vapid t=([^,]+), k=(.+)$/);
    assert.equal(key, k.publicKey);
    const [head, body, sig] = jwt.split('.');
    assert.equal(JSON.parse(Buffer.from(body, 'base64url')).aud, 'https://fcm.googleapis.com');
    const pub = Buffer.from(k.publicKey, 'base64url');
    const pubKey = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
    assert.ok(crypto.verify('sha256', Buffer.from(head + '.' + body), { key: pubKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  });
  test('принимаются только адреса настоящих сервисов push', () => {
    assert.ok(webpush.validEndpoint('https://fcm.googleapis.com/fcm/send/x'));
    assert.ok(webpush.validEndpoint('https://web.push.apple.com/abc'));
    assert.ok(webpush.validEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x'));
    for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.com/x', 'https://fcm.googleapis.com.evil.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com:8443/x', 'https://u:p@fcm.googleapis.com/x', 'javascript:alert(1)']) {
      assert.equal(webpush.validEndpoint(bad), false, bad);
    }
  });
});

describe('API push, рассылки, приложение', () => {
  let S, A;
  before(async () => { S = await startServer({ PUSH_DRY_RUN: '1', SMS_LOGIN: '1' }); A = await adminHeaders(S.call); });
  after(() => S.stop());

  test('открытый ключ VAPID отдаётся в настройках', async () => {
    const c = await S.call('GET', '/api/config');
    assert.equal(Buffer.from(c.json.push.key, 'base64url').length, 65);
  });
  test('подписка проверяет адрес и ключи', async () => {
    assert.equal((await S.call('POST', '/api/push/subscribe', subBody({ endpoint: 'https://evil.com/x' }))).status, 400);
    assert.equal((await S.call('POST', '/api/push/subscribe', subBody({ keys: { p256dh: 'abc', auth: 'def' } }))).status, 400);
    const ok = await S.call('POST', '/api/push/subscribe', subBody());
    assert.equal(ok.status, 200); assert.equal(ok.json.marketing, false);
  });
  test('согласие на акции включается и выключается, рассылка видит получателей', async () => {
    const b = subBody({ marketing: true });
    assert.equal((await S.call('POST', '/api/push/subscribe', b)).json.marketing, true);
    let d = await S.call('GET', '/api/admin/broadcasts', undefined, A);
    const before = d.json.audience;
    assert.ok(before >= 1);
    await S.call('POST', '/api/push/subscribe', { ...b, marketing: false });
    d = await S.call('GET', '/api/admin/broadcasts', undefined, A);
    assert.equal(d.json.audience, before - 1);
    // смена подписки браузером переносит согласие
    await S.call('POST', '/api/push/subscribe', { ...b, marketing: true });
    const moved = subBody({ replaces: b.endpoint });
    assert.equal((await S.call('POST', '/api/push/subscribe', moved)).json.marketing, true);
    d = await S.call('GET', '/api/admin/broadcasts', undefined, A);
    assert.equal(d.json.audience, before);
  });
  test('рассылка: проверка текста, ссылки и лимита в сутки', async () => {
    assert.equal((await S.call('POST', '/api/admin/broadcasts', { texts: { kk: { title: 'a', body: 'b' } } }, A)).status, 400);
    assert.equal((await S.call('POST', '/api/admin/broadcasts', { texts: { ru: { title: 'x', body: 'y' } } })).status, 401);
    for (let i = 0; i < 3; i++) {
      const r = await S.call('POST', '/api/admin/broadcasts', { texts: { ru: { title: 'Тыква со скидкой', body: 'Сегодня −20% на Pumpkin latte' } }, url: '//evil.com' }, A);
      assert.equal(r.status, 202);
    }
    assert.equal((await S.call('POST', '/api/admin/broadcasts', { texts: { ru: { title: 'x', body: 'y' } } }, A)).status, 429);
    await new Promise(r => setTimeout(r, 300));
    const d = await S.call('GET', '/api/admin/broadcasts', undefined, A);
    assert.equal(d.json.left, 0);
    assert.equal(d.json.items[0].url, '/', 'внешняя ссылка заменена на главную');
    assert.ok(d.json.items.every(b => b.done && b.sent === b.audience));
  });
  test('заказ «готов» с подпиской гостя не ломает работу бариста', async () => {
    const o = await S.call('POST', '/api/orders', orderBody());
    assert.equal((await S.call('POST', '/api/push/subscribe', subBody({ order: o.json.token }))).status, 200);
    const L = await S.call('POST', '/api/staff/login', { pin: '1234', locationId: 'all' });
    const r = await S.call('PATCH', '/api/staff/orders/' + o.json.token, { status: 'ready' }, { 'x-staff-token': L.json.token });
    assert.equal(r.status, 200);
  });
  test('приложение: CORS только для гостевых запросов', async () => {
    const app = { Origin: 'capacitor://localhost' };
    const pre = await S.call('OPTIONS', '/api/orders', undefined, { ...app, 'Access-Control-Request-Method': 'POST' });
    assert.equal(pre.status, 204); assert.equal(pre.headers.get('access-control-allow-origin'), 'capacitor://localhost');
    assert.equal((await S.call('OPTIONS', '/api/admin/stats', undefined, app)).status, 403);
    assert.equal((await S.call('OPTIONS', '/api/orders', undefined, { Origin: 'https://evil.com' })).status, 403);
    const ok = await S.call('POST', '/api/orders', orderBody(), app);
    assert.equal(ok.status, 201); assert.equal(ok.headers.get('access-control-allow-origin'), 'capacitor://localhost');
    assert.equal((await S.call('POST', '/api/orders', orderBody(), { Origin: 'https://evil.com' })).status, 403);
    assert.equal((await S.call('POST', '/api/staff/login', { pin: '1234', locationId: 'all' }, app)).status, 403);
    // обычный сайт не получает заголовков CORS
    assert.equal((await S.call('GET', '/api/menu')).headers.get('access-control-allow-origin'), null);
  });
  test('приложение: вход в клуб по токену без cookie', async () => {
    const phone = '87015557777';
    const req = await S.call('POST', '/api/auth/request', { phone, consent: true });
    const web = await S.call('POST', '/api/auth/verify', { phone, code: req.json.demoCode, consent: true });
    assert.equal(web.json.token, undefined, 'сайту токен не отдаётся');
    // вход как из приложения (другой номер: повторный код по тому же номеру можно только через минуту).
    // Cookie: x=1 подменяет cookie сайта из jar, чтобы проверить именно вход по токену
    const p2 = '87015557778';
    const r2 = await S.call('POST', '/api/auth/request', { phone: p2, consent: true });
    const v = await S.call('POST', '/api/auth/verify', { phone: p2, code: r2.json.demoCode, consent: true, app: true }, { Origin: 'capacitor://localhost' });
    assert.match(v.json.token, /^[a-f0-9]{64}$/);
    const me = await S.call('GET', '/api/me', undefined, { Authorization: 'Bearer ' + v.json.token, Cookie: 'x=1' });
    assert.equal(me.json.customer.phone, '77015557778');
    // устройство участника привязывается к нему, удаление аккаунта удаляет и подписки
    const sb = subBody({ marketing: true });
    await S.call('POST', '/api/push/subscribe', sb, { Authorization: 'Bearer ' + v.json.token, Cookie: 'x=1' });
    const a1 = (await S.call('GET', '/api/admin/broadcasts', undefined, A)).json.devices;
    assert.equal((await S.call('POST', '/api/me/delete', {}, { Authorization: 'Bearer ' + v.json.token, Cookie: 'x=1' })).status, 200);
    assert.equal((await S.call('GET', '/api/admin/broadcasts', undefined, A)).json.devices, a1 - 1);
    assert.equal((await S.call('GET', '/api/me', undefined, { Authorization: 'Bearer ' + v.json.token, Cookie: 'x=1' })).json.customer, null);
  });
});
