// Отправка push по каналам. Сейчас работает web (браузер и PWA).
// Для приложений в магазинах (этап 2) сюда добавятся fcm (Android) и apns (iOS): таблица и вызовы уже общие.
const webpush = require('./webpush');

function createPush({ P, vapid }) {
  const senders = {
    web: (sub, payload, opt) => webpush.send(sub, payload, vapid, opt)
    // fcm: ..., apns: ...  (этап 2)
  };

  async function sendOne(sub, payload, opt) {
    const fn = senders[sub.kind];
    if (!fn) return { ok: false, skipped: true };
    const r = await fn(sub, payload, opt);
    if (r.ok) P('UPDATE push_subs SET last_ok_at = ?, fails = 0 WHERE id = ?').run(Date.now(), sub.id);
    else if (r.gone) removeSub(sub.id);
    else {
      P('UPDATE push_subs SET fails = fails + 1 WHERE id = ?').run(sub.id);
      // устройство, которое 20 раз подряд не приняло push, считаем потерянным
      P('DELETE FROM push_subs WHERE id = ? AND fails >= 20').run(sub.id);
    }
    return r;
  }
  function removeSub(id) {
    P('DELETE FROM push_order_subs WHERE sub_id = ?').run(id);
    P('DELETE FROM push_subs WHERE id = ?').run(id);
  }
  // много получателей: пачками, чтобы не открывать сотни соединений разом
  async function sendMany(subs, payloadFor, opt, batch = 20) {
    let sent = 0, failed = 0;
    for (let i = 0; i < subs.length; i += batch) {
      const res = await Promise.all(subs.slice(i, i + batch).map(s => sendOne(s, payloadFor(s), opt).catch(() => ({ ok: false }))));
      for (const r of res) { if (r.ok) sent++; else if (!r.skipped) failed++; }
    }
    return { sent, failed };
  }
  return { sendOne, sendMany, removeSub };
}

module.exports = { createPush };
