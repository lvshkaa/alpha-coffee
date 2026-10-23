// Web Push без зависимостей: подпись VAPID (RFC 8292) и шифрование aes128gcm (RFC 8291).
// Уведомление уходит в сервис push браузера (Google, Apple, Mozilla, Microsoft), тот доставляет его на телефон.
const crypto = require('crypto');

const b64u = buf => Buffer.from(buf).toString('base64url');
const unb64u = s => Buffer.from(String(s || ''), 'base64url');

// принимаем адреса только настоящих сервисов push: иначе подписка стала бы способом заставить сервер стучаться куда угодно
const PUSH_HOSTS = ['.googleapis.com', '.push.apple.com', '.push.services.mozilla.com', '.notify.windows.com'];
function validEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return false;
  const host = '.' + u.hostname.toLowerCase();
  return PUSH_HOSTS.some(h => host.endsWith(h));
}
// ключи подписки: p256dh это открытая точка P-256 (65 байт, начинается с 0x04), auth это 16 случайных байт
function validKeys(keys) {
  const p = unb64u(keys && keys.p256dh), a = unb64u(keys && keys.auth);
  return p.length === 65 && p[0] === 4 && a.length === 16;
}

// --- ключи VAPID: пара P-256; открытая часть уходит в браузер при подписке ---
function generateVapid() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  return { publicKey: b64u(publicKey.export({ format: 'der', type: 'spki' }).subarray(-65)), privateKey: jwk.d };
}
function vapidKeyObject(publicKey, privateKey) {
  const pub = unb64u(publicKey);
  if (pub.length !== 65 || pub[0] !== 4 || unb64u(privateKey).length !== 32) throw new Error('VAPID: неверные ключи');
  return crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) } });
}
function vapidHeader(endpoint, vapid) {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: vapid.subject }));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key: vapid.key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${vapid.publicKey}`;
}

// --- шифрование содержимого (одна запись aes128gcm) ---
function encrypt(payload, keys, rs = 4096) {
  const uaPublic = unb64u(keys.p256dh), authSecret = unb64u(keys.auth);
  const ecdh = crypto.createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const plain = Buffer.concat([Buffer.from(payload), Buffer.from([2])]); // 0x02: последняя запись
  if (plain.length + 16 > rs) throw new Error('push: слишком длинное сообщение');
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0); head.writeUInt32BE(rs, 16); head[20] = asPublic.length;
  return Buffer.concat([head, asPublic, ct]);
}

// отправка одного уведомления. gone: подписка больше не действует, её надо удалить
async function send(sub, payload, vapid, { ttl = 3600, urgency = 'normal', topic } = {}) {
  if (!validEndpoint(sub.endpoint)) return { ok: false, gone: true, status: 0 };
  const headers = {
    'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm',
    TTL: String(ttl), Urgency: urgency, Authorization: vapidHeader(sub.endpoint, vapid)
  };
  if (topic) headers.Topic = String(topic).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  const body = encrypt(JSON.stringify(payload), { p256dh: sub.p256dh, auth: sub.auth });
  // автотесты: всё собрано и зашифровано, но наружу не уходит
  if (process.env.PUSH_DRY_RUN === '1') return { ok: true, gone: false, status: 201 };
  try {
    const r = await fetch(sub.endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(10000), redirect: 'error' });
    await r.arrayBuffer().catch(() => {});
    return { ok: r.status >= 200 && r.status < 300, gone: r.status === 404 || r.status === 410, status: r.status };
  } catch (e) {
    return { ok: false, gone: false, status: 0, error: String(e.message).slice(0, 120) };
  }
}

module.exports = { validEndpoint, validKeys, generateVapid, vapidKeyObject, vapidHeader, encrypt, send, b64u, unb64u };
