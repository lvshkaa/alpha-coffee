// Клуб без SMS: гостья вводит номер и получает карту клуба с QR на экране телефона.
// Бонусы начисляются на номер (это безопасно: они достаются владельцу номера), а тратятся только на кассе:
// бариста сканирует QR (или вводит код с карты), видит имя и баланс и списывает. Онлайн бонусами по карте не платят.
// Защита: карта на номер выдаётся один раз; повторно номер не откроет чужую карту, перевыпуск делает бариста при гостье.
const crypto = require('crypto');

function createClubCard({ db, tx, P, clean, normPhone, sha, limits, clientIp, adjustBonus, audit, club, legalVersion, SESSION_TTL, sessionCookie }) {
  const cols = t => db.prepare('PRAGMA table_info(' + t + ')').all().map(c => c.name);
  if (!cols('customers').includes('card_token')) db.exec('ALTER TABLE customers ADD COLUMN card_token TEXT');
  if (!cols('customers').includes('card_at')) db.exec('ALTER TABLE customers ADD COLUMN card_at INTEGER');
  // карта подтверждена на кассе (бариста видел гостя с QR): после этого бонусы можно тратить и онлайн
  if (!cols('customers').includes('card_verified_at')) db.exec('ALTER TABLE customers ADD COLUMN card_verified_at INTEGER');
  if (!cols('sessions').includes('kind')) db.exec("ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'sms'");
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_card ON customers(card_token)');

  const PREFIX = 'ALPHA-CLUB:';
  const newToken = () => crypto.randomBytes(15).toString('base64url'); // 20 символов, подобрать нельзя
  const mask = phone => '+7 ' + phone.slice(1, 4) + ' *** ** ' + phone.slice(9);
  // код с QR: «ALPHA-CLUB:токен»; сканер-клавиатура иногда добавляет пробелы или меняет раскладку двоеточия
  const tokenOf = code => { const s = String(code || '').trim(); const m = s.match(/([A-Za-z0-9_-]{20})\s*$/); return m && (s.startsWith(PREFIX) || s.length === 20) ? m[1] : null; };

  // гостья без карты, но с номером участника: кэшбэк уходит владельцу номера, скидок и списаний нет
  const byPhone = raw => { const ph = normPhone(raw); return ph ? P('SELECT * FROM customers WHERE phone = ?').get(ph) || null : null; };

  function join(req, body, lang) {
    if (limits.hit('club-join:' + clientIp(req), 3600e3, 10)) return { status: 429, error: 'Слишком много попыток, попробуйте позже' };
    if (body.consent !== true) return { status: 400, error: 'Подтвердите согласие с условиями' };
    const phone = normPhone(body.phone);
    if (!phone) return { status: 400, error: 'Введите номер телефона полностью' };
    const name = clean(body.name, 60);
    let c = P('SELECT * FROM customers WHERE phone = ?').get(phone);
    // карта уже выдана на этот номер: чужой телефон её не откроет
    if (c && c.card_token) return { status: 409, error: 'card_exists' };
    const token = newToken(), session = crypto.randomBytes(32).toString('hex'), now = Date.now();
    tx(db, () => {
      if (!c) c = P('SELECT * FROM customers WHERE id = ?').get(P('INSERT INTO customers (phone, name, created_at) VALUES (?,?,?)').run(phone, name, now).lastInsertRowid);
      else if (!c.name && name) P('UPDATE customers SET name = ? WHERE id = ?').run(name, c.id);
      P('UPDATE customers SET card_token = ?, card_at = ?, card_verified_at = NULL, consent_at = ?, consent_version = ?, marketing = ? WHERE id = ?')
        .run(token, now, now, legalVersion, body.marketing === true ? 1 : 0, c.id);
      P("INSERT INTO sessions (token_hash, customer_id, expires_at, kind) VALUES (?,?,?,'card')").run(sha(session), c.id, now + SESSION_TTL * 4);
    });
    return { status: 200, session, body: { ok: true, customer: { name: name || c.name, phone, bonus: c.bonus } } };
  }

  // для бариста: найти участника по QR (можно всё) или по номеру (только начислить)
  function lookup(code) {
    const tk = tokenOf(code);
    if (tk) {
      const c = P('SELECT * FROM customers WHERE card_token = ?').get(tk);
      return c ? { c, byQr: true } : null;
    }
    const c = byPhone(code);
    return c ? { c, byQr: false } : null;
  }
  // защита от кражи бонусов: не больше 3 списаний по карте за сутки (кофейня и шоурум вместе)
  const SPEND_PER_DAY = 3;
  // считаются все списания: на кассе кофейни, в шоуруме и в онлайн-заказах ('order')
  const spendCheck = id => P("SELECT COUNT(*) n FROM bonus_tx WHERE customer_id = ? AND reason IN ('till_spend','shop_spend','order') AND delta < 0 AND created_at > ?").get(id, Date.now() - 86400e3).n >= SPEND_PER_DAY
    ? 'По этой карте уже было ' + SPEND_PER_DAY + ' списания за сутки. Если гость не списывал, позовите менеджера: карту можно перевыпустить' : null;
  const view = (c, byQr) => ({ id: c.id, name: c.name || '', phone: mask(c.phone), bonus: c.bonus, byQr, hasCard: !!c.card_token, cardAt: c.card_at || null, verified: !!c.card_verified_at, ref: byQr ? PREFIX + c.card_token : c.phone,
    history: P('SELECT delta, reason, created_at FROM bonus_tx WHERE customer_id = ? ORDER BY id DESC LIMIT 5').all(c.id) });

  async function staff(req, p, send, me, readBody) {
    if (!p.startsWith('/api/staff/club/')) return false;
    if (me.role === 'seller') return send(403, { error: 'Нет доступа' }), true;
    if (limits.hit('club-look:' + me.id, 60e3, 60)) return send(429, { error: 'Слишком много запросов' }), true;
    const b = await readBody(req);
    const found = lookup(b.code);
    if (p === '/api/staff/club/lookup') return send(found ? 200 : 404, found ? view(found.c, found.byQr) : { error: 'Участник не найден' }), true;
    if (!found) return send(404, { error: 'Участник не найден' }), true;
    const { c, byQr } = found;
    const check = Math.round(Number(b.check));
    // начислить кэшбэк за покупку на кассе: можно и по номеру (бонусы получает владелец номера)
    if (p === '/api/staff/club/earn') {
      if (!(check > 0 && check <= 500000)) return send(400, { error: 'Укажите сумму чека' }), true;
      const n = Math.floor(check * club.cashbackPercent / 100);
      tx(db, () => adjustBonus(c.id, n, 'till_cashback', null));
      audit(me.name, 'club.earn', `${c.id}: +${n} (чек ${check})`, req);
      return send(200, { ...view(P('SELECT * FROM customers WHERE id = ?').get(c.id), byQr), added: n }), true;
    }
    // списать бонусами часть чека: только по QR с телефона гостьи
    if (p === '/api/staff/club/spend') {
      if (!byQr) return send(403, { error: 'Списать бонусы можно только по QR с телефона гостя' }), true;
      if (!(check > 0 && check <= 500000)) return send(400, { error: 'Укажите сумму чека' }), true;
      const max = Math.min(c.bonus, Math.floor(check * club.maxBonusPercent / 100));
      const n = Math.round(Number(b.amount ?? max));
      if (!(n > 0) || n > max) return send(400, { error: `Можно списать до ${max} бонусов` }), true;
      const why = spendCheck(c.id);
      if (why) return send(429, { error: why }), true;
      tx(db, () => adjustBonus(c.id, -n, 'till_spend', null));
      audit(me.name, 'club.spend', `${c.id}: -${n} (чек ${check})`, req);
      return send(200, { ...view(P('SELECT * FROM customers WHERE id = ?').get(c.id), byQr), spent: n, toPay: check - n }), true;
    }
    // подтвердить карту: гость лично показал QR, бариста сверил имя. Только по QR, по номеру нельзя
    if (p === '/api/staff/club/verify') {
      const r = verify(found, me.name, req);
      return send(r.status, r.body), true;
    }
    // перевыпуск карты (новый телефон, удалили приложение): только менеджер, при гостье. Старый QR перестаёт работать.
    if (p === '/api/staff/club/reset') {
      if (me.role !== 'manager') return send(403, { error: 'Перевыпустить карту может менеджер' }), true;
      tx(db, () => {
        P('UPDATE customers SET card_token = NULL, card_verified_at = NULL WHERE id = ?').run(c.id);
        P("DELETE FROM sessions WHERE customer_id = ? AND kind = 'card'").run(c.id);
      });
      audit(me.name, 'club.reset', String(c.id), req);
      return send(200, { ok: true }), true;
    }
    return send(404, { error: 'Не найдено' }), true;
  }

  function verify(found, actor, req) {
    if (!found) return { status: 404, body: { error: 'Участник не найден' } };
    if (!found.byQr) return { status: 403, body: { error: 'Подтвердить карту можно только по QR с телефона гостя' } };
    if (!found.c.card_verified_at) {
      P('UPDATE customers SET card_verified_at = ? WHERE id = ?').run(Date.now(), found.c.id);
      audit(actor, 'club.verify', String(found.c.id), req);
    }
    return { status: 200, body: view(P('SELECT * FROM customers WHERE id = ?').get(found.c.id), true) };
  }
  // можно ли тратить бонусы онлайн: карта подтверждена на кассе (или старый вход по SMS, если он включён)
  const canSpendOnline = c => !!c && (c.session_kind !== 'card' || !!c.card_verified_at);

  return { join, staff, byPhone, lookup, view, spendCheck, verify, canSpendOnline, PREFIX };
}

module.exports = { createClubCard };
