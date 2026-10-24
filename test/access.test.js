// Вход владельца с кодом из Google Authenticator и вход персонала только с одобренных устройств.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminHeaders } = require('./helpers');
const totp = require('../lib/totp');

let S, A;
before(async () => { S = await startServer(); A = await adminHeaders(S.call); });
after(() => S.stop());

const step = () => Math.floor(Date.now() / 30000);
const DEV1 = 'a'.repeat(32), DEV2 = 'b'.repeat(32);
// код устройства на экране: первые 4 знака хеша (сам код из браузера сервер не хранит)
const codeOf = d => require('node:crypto').createHash('sha256').update(d).digest('hex').slice(0, 4).toUpperCase();

describe('код из телефона для владельца', () => {
  let secret;
  test('по умолчанию вход только по PIN', async () => {
    assert.equal((await S.call('GET', '/api/admin/login-info')).json.totp, false);
  });
  test('подключение: ключ, QR-ссылка и включение только верным кодом', async () => {
    const r = await S.call('POST', '/api/admin/2fa/setup', {}, A);
    assert.equal(r.status, 200); assert.match(r.json.secret, /^[A-Z2-7]{16}$/);
    assert.ok(r.json.uri.startsWith('otpauth://totp/ALPHA?secret=' + r.json.secret));
    secret = r.json.secret;
    assert.equal(require('../public/qr.js').qrMatrix(r.json.uri).length, 33, 'ссылка помещается в QR версии 4');
    assert.equal((await S.call('POST', '/api/admin/2fa/enable', { code: '000000' === totp.codeAt(secret, step()) ? '111111' : '000000' }, A)).status, 400);
    assert.equal((await S.call('POST', '/api/admin/2fa/enable', { code: totp.codeAt(secret, step()) }, A)).status, 200);
    assert.equal((await S.call('GET', '/api/admin/login-info')).json.totp, true);
  });
  test('вход: одного PIN мало, нужен код; тот же код второй раз не подходит', async () => {
    const noCode = await S.call('POST', '/api/admin/login', { pin: '0000' });
    assert.equal(noCode.status, 401); assert.match(noCode.json.error, /код/);
    const code = totp.codeAt(secret, step());
    assert.equal((await S.call('POST', '/api/admin/login', { pin: '9999', code })).status, 401, 'чужой PIN с верным кодом');
    const ok = await S.call('POST', '/api/admin/login', { pin: '0000', code });
    assert.equal(ok.status, 200); assert.ok(ok.json.token);
    assert.equal((await S.call('POST', '/api/admin/login', { pin: '0000', code })).status, 401, 'повтор того же кода');
  });
  test('отключить можно только с действующим кодом', async () => {
    assert.equal((await S.call('POST', '/api/admin/2fa/disable', { code: '' }, A)).status, 400);
    assert.equal((await S.call('POST', '/api/admin/2fa/disable', { code: totp.codeAt(secret, step() + 1) }, A)).status, 200);
    assert.equal((await S.call('GET', '/api/admin/login-info')).json.totp, false);
    assert.equal((await S.call('POST', '/api/admin/login', { pin: '0000' })).status, 200);
  });
});

describe('устройства персонала', () => {
  const login = (pin, dev) => S.call('POST', '/api/staff/login', { pin, locationId: 'all' }, { 'x-staff-device': dev });
  let token;
  test('пока режим выключен, устройство запоминается при входе', async () => {
    const r = await login('1234', DEV1);
    assert.equal(r.status, 200); token = r.json.token;
    const d = (await S.call('GET', '/api/admin/devices', undefined, A)).json;
    assert.equal(d.only, false);
    const dev = d.devices.find(x => x.code === codeOf(DEV1));
    assert.ok(dev); assert.equal(dev.staff_name, 'Менеджер'); assert.equal(dev.approved, false);
  });
  test('включить режим без одобренных устройств нельзя', async () => {
    assert.equal((await S.call('POST', '/api/admin/devices/mode', { only: true }, A)).status, 400);
  });
  test('одобряем планшет и включаем: с чужого устройства PIN даже не проверяется', async () => {
    const dev = (await S.call('GET', '/api/admin/devices', undefined, A)).json.devices.find(x => x.code === codeOf(DEV1));
    assert.equal((await S.call('PATCH', '/api/admin/devices/' + dev.id, { approved: true }, A)).status, 200);
    assert.equal((await S.call('POST', '/api/admin/devices/mode', { only: true }, A)).status, 200);
    const other = await login('1234', DEV2);
    assert.equal(other.status, 403); assert.equal(other.json.code, 'device'); assert.equal(other.json.device, codeOf(DEV2));
    const wrongPin = await login('5555', DEV2);
    assert.equal(wrongPin.status, 403, 'ответ тот же, что с верным PIN: подбирать бесполезно');
    assert.equal((await S.call('POST', '/api/staff/login', { pin: '1234', locationId: 'all' })).status, 403, 'без кода устройства тоже нельзя');
    assert.equal((await login('1234', DEV1)).status, 200);
  });
  test('сессия работает только вместе с одобренным устройством', async () => {
    assert.equal((await S.call('GET', '/api/staff/me', undefined, { 'x-staff-token': token, 'x-staff-device': DEV1 })).status, 200);
    assert.equal((await S.call('GET', '/api/staff/me', undefined, { 'x-staff-token': token, 'x-staff-device': DEV2 })).status, 403);
  });
  test('последнее одобренное устройство нельзя убрать, пока режим включён', async () => {
    const dev = (await S.call('GET', '/api/admin/devices', undefined, A)).json.devices.find(x => x.code === codeOf(DEV1));
    assert.equal((await S.call('PATCH', '/api/admin/devices/' + dev.id, { approved: false }, A)).status, 400);
    assert.equal((await S.call('POST', '/api/admin/devices/mode', { only: false }, A)).status, 200);
    assert.equal((await login('1234', DEV2)).status, 200, 'режим выключен: снова можно с любого устройства');
  });
});

describe('вход по SMS выключен', () => {
  test('без SMS_LOGIN=1 вход по номеру и коду закрыт: по одному номеру в чужой аккаунт не войти', async () => {
    const r = await S.call('POST', '/api/auth/request', { phone: '87015550099', consent: true });
    assert.equal(r.status, 404); assert.equal(r.json.demoCode, undefined);
    assert.equal((await S.call('POST', '/api/auth/verify', { phone: '87015550099', code: '123456', consent: true })).status, 404);
    assert.equal((await S.call('GET', '/api/config')).json.demoSms, false);
  });
});

describe('замок входа владельца', () => {
  test('с кодом из телефона чужие неудачные попытки не запирают владельца', async () => {
    const s = await startServer({ TRUST_PROXY_HOPS: '1' }); // адреса берутся из заголовка, как за прокси Render
    try {
      const A2 = await adminHeaders(s.call);
      const { secret } = (await s.call('POST', '/api/admin/2fa/setup', {}, A2)).json;
      assert.equal((await s.call('POST', '/api/admin/2fa/enable', { code: totp.codeAt(secret, step()) }, A2)).status, 200);
      // 40 неудач с разных адресов: раньше это закрывало вход всем на 15 минут
      for (let i = 0; i < 40; i++) await s.call('POST', '/api/admin/login', { pin: '1111' }, { 'x-forwarded-for': `10.9.${i}.1` });
      const ok = await s.call('POST', '/api/admin/login', { pin: '0000', code: totp.codeAt(secret, step() + 1) });
      assert.equal(ok.status, 200);
    } finally { s.stop(); }
  });
});

describe('список новых устройств', () => {
  test('адреса одной сети в разных записях считаются одной подсетью', () => {
    const { createDevices } = require('../lib/devices');
    const d = createDevices({ db: { exec() {}, prepare: () => ({ all: () => [{ name: 'net' }] }) }, P: () => ({}), sha: x => x, metaGet() {}, metaSet() {}, clientIp() {}, limits: {}, audit() {} });
    assert.equal(d.subnet('203.0.113.77'), d.subnet('::ffff:203.0.113.5'));
    assert.equal(d.subnet('2001:db8:1:2::9'), d.subnet('2001:0DB8:0001:0002:0000:0000:0000:0001'));
    assert.notEqual(d.subnet('2001:db8:1:3::9'), d.subnet('2001:db8:1:2::9'));
  });
  test('одна сеть занимает не больше 5 мест и чужие записи не вытесняет', async () => {
    const s = await startServer({ TRUST_PROXY_HOPS: '1' });
    try {
      const A2 = await adminHeaders(s.call);
      const reg = (i, ip) => s.call('POST', '/api/staff/login', { pin: '5555', locationId: 'all' }, { 'x-staff-device': String(i).padStart(2, '0').repeat(16), 'x-forwarded-for': ip });
      await reg(90, '198.51.100.7'); // настоящий планшет из другой сети
      for (let i = 0; i < 8; i++) await reg(i, '203.0.113.' + (10 + i)); // злоумышленник из одной подсети /24
      const list = (await s.call('GET', '/api/admin/devices', undefined, A2)).json.devices;
      assert.equal(list.filter(d => d.ip.startsWith('203.0.113.')).length, 5, 'с одной подсети не больше 5');
      assert.ok(list.some(d => d.ip === '198.51.100.7'), 'чужой планшет на месте');
    } finally { s.stop(); }
  });
});
