// Одноразовые коды для входа владельца (RFC 6238, как в Google Authenticator): 6 цифр, меняются каждые 30 секунд.
const crypto = require('crypto');

const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function toBase32(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += ABC[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits) out += ABC[(val << (5 - bits)) & 31];
  return out;
}
function fromBase32(s) {
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const ch of clean) { val = (val << 5) | ABC.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}

// ключ 80 бит: 16 символов, удобно вводить вручную
const newSecret = () => toBase32(crypto.randomBytes(10));

function codeAt(secret, step, digits = 6) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', fromBase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, '0');
}

// Проверка кода с допуском ±30 секунд (часы телефона могут спешить). Возвращает шаг времени или null.
// Код с шагом не новее lastStep не принимается: один и тот же код дважды не войдёт.
function verify(secret, input, lastStep = -1, now = Date.now()) {
  const code = String(input || '').replace(/\D/g, '');
  if (code.length !== 6) return null;
  const s = Math.floor(now / 30000);
  for (const d of [0, -1, 1]) {
    const step = s + d;
    if (step <= lastStep) continue;
    if (crypto.timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(code))) return step;
  }
  return null;
}

// ссылка для приложения-аутентификатора (QR версии 4 вмещает её целиком)
const uri = (secret, label = 'ALPHA') => `otpauth://totp/${label}?secret=${secret}&issuer=${label}`;

module.exports = { newSecret, codeAt, verify, uri, toBase32, fromBase32 };
