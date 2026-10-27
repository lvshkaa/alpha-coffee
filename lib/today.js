// Экран «Сегодня» для руководителя: выручка кофейни и шоурума за сегодня и вчера, заказы в работе
// и список того, что требует внимания. Считается так же, как обычная аналитика: выручка = сумма заказа
// до вычета бонусов, без отменённых и ждущих оплаты; в шоуруме только оплаченные или выданные.
const DAY = 86400e3;

function createToday({ db, tzH, sla = 7 }) {
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const dayStart = ts => Math.floor((ts + tzH * 3600e3) / DAY) * DAY - tzH * 3600e3;
  const money = (rows, f = r => r.total) => rows.reduce((s, r) => s + f(r), 0);
  const pack = rows => ({ orders: rows.length, revenue: money(rows), avgCheck: rows.length ? Math.round(money(rows) / rows.length) : 0 });
  const delta = (cur, prev) => (prev ? Math.round((cur - prev) / prev * 100) : null);

  // выручка по дням за 7 дней, последний элемент — сегодня
  function week(rows, from) {
    const out = Array.from({ length: 7 }, () => 0);
    for (const r of rows) { const i = Math.floor((r.created_at - from) / DAY); if (i >= 0 && i < 7) out[i] += r.total; }
    return out;
  }

  function build(opts = {}) {
    const now = Date.now(), sod = dayStart(now), ysod = sod - DAY, from = sod - 6 * DAY;
    const sameTime = now - DAY; // «вчера к этому же часу»: честное сравнение, пока день не закончился

    // --- кофейня ---
    const co = all('SELECT * FROM orders WHERE created_at >= ?', from).filter(r => r.status !== 'cancelled' && r.status !== 'awaiting_payment');
    const coToday = co.filter(r => r.created_at >= sod), coYest = co.filter(r => r.created_at >= ysod && r.created_at < sod);
    const coYestSoFar = coYest.filter(r => r.created_at <= sameTime);
    const active = all("SELECT status, created_at FROM orders WHERE status IN ('new','preparing','ready')");
    const coffee = {
      today: pack(coToday), yesterday: pack(coYest), yesterdaySoFar: pack(coYestSoFar),
      delta: { revenue: delta(money(coToday), money(coYestSoFar)), orders: delta(coToday.length, coYestSoFar.length) },
      week: week(co, from),
      active: { new: active.filter(a => a.status === 'new').length, preparing: active.filter(a => a.status === 'preparing').length, ready: active.filter(a => a.status === 'ready').length },
      late: active.filter(a => a.status === 'new' && now - a.created_at > sla * 60e3).length
    };

    // --- шоурум ---
    const so = all("SELECT * FROM shop_orders WHERE created_at >= ? AND status NOT IN ('cancelled','awaiting_payment')", from).filter(o => o.paid || o.status === 'done');
    const soToday = so.filter(r => r.created_at >= sod), soYest = so.filter(r => r.created_at >= ysod && r.created_at < sod);
    const soYestSoFar = soYest.filter(r => r.created_at <= sameTime);
    const online = all("SELECT status, payment, reserve_until, created_at FROM shop_orders WHERE channel = 'online' AND status IN ('new','packing','ready','awaiting_payment')");
    const shop = {
      today: pack(soToday), yesterday: pack(soYest), yesterdaySoFar: pack(soYestSoFar),
      delta: { revenue: delta(money(soToday), money(soYestSoFar)), orders: delta(soToday.length, soYestSoFar.length) },
      week: week(so, from),
      store: soToday.filter(o => o.channel === 'store').length, onlineToday: soToday.filter(o => o.channel === 'online').length,
      active: { new: online.filter(o => o.status === 'new').length, packing: online.filter(o => o.status === 'packing').length, ready: online.filter(o => o.status === 'ready').length, awaiting: online.filter(o => o.status === 'awaiting_payment').length }
    };

    const total = { today: coffee.today.revenue + shop.today.revenue, yesterdaySoFar: coffee.yesterdaySoFar.revenue + shop.yesterdaySoFar.revenue, yesterday: coffee.yesterday.revenue + shop.yesterday.revenue };
    total.delta = delta(total.today, total.yesterdaySoFar);
    total.week = coffee.week.map((v, i) => v + shop.week[i]);

    // --- что требует внимания ---
    const attention = [];
    const add = (k, level, n, names, go) => { if (n > 0) attention.push({ k, level, n, names: names || [], go }); };
    add('late', 'warn', coffee.late, [], 'stats');
    add('shopnew', 'warn', shop.active.new, [], 'sorders');
    const soon = online.filter(o => o.payment === 'reserve' && o.reserve_until && o.reserve_until - now < 3 * 3600e3 && o.reserve_until > now).length;
    add('reserve', 'info', soon, [], 'sorders');
    const supOut = all("SELECT DISTINCT s.name FROM supply_state st JOIN supplies s ON s.id = st.supply_id WHERE s.active = 1 AND st.level = 'out' ORDER BY s.name");
    const supLow = all("SELECT DISTINCT s.name FROM supply_state st JOIN supplies s ON s.id = st.supply_id WHERE s.active = 1 AND st.level = 'low' ORDER BY s.name");
    add('supply_out', 'warn', supOut.length, supOut.slice(0, 4).map(r => r.name), 'stats');
    add('supply_low', 'info', supLow.length, supLow.slice(0, 4).map(r => r.name), 'stats');
    const low = all(`SELECT p.name, v.size, v.color, v.stock FROM shop_variants v JOIN shop_products p ON p.id = v.product_id
      WHERE p.active = 1 AND v.stock <= 1 AND v.id IN (SELECT variant_id FROM shop_moves WHERE reason IN ('online','store','cancel') AND at >= ? GROUP BY variant_id HAVING -SUM(delta) >= 2)
      ORDER BY v.stock, p.name LIMIT 20`, now - 30 * DAY); // «ходовые»: минимум две продажи за 30 дней
    add('shoplow', 'info', low.length, low.slice(0, 3).map(v => [v.name, v.size, v.color].filter(Boolean).join(' ')), 'sstats');
    add('waitlist', 'info', one('SELECT COUNT(*) n FROM shop_waitlist WHERE notified_at IS NULL').n, [], 'sorders');
    add('review_bad', 'warn', one("SELECT COUNT(*) n FROM reviews WHERE status = 'published' AND reply = '' AND rating <= 3").n, [], 'reviews');
    add('review_new', 'info', one("SELECT COUNT(*) n FROM reviews WHERE status = 'published' AND reply = '' AND rating >= 4 AND created_at >= ?", now - 7 * DAY).n, [], 'reviews');
    add('paymismatch', 'warn', one("SELECT COUNT(*) n FROM audit WHERE action = 'pay.mismatch' AND at >= ?", now - DAY).n, [], 'sys');
    if (opts.totp === false) add('no2fa', 'info', 1, [], 'sys');

    return { now, sla, coffee, shop, total, attention };
  }
  return { build };
}

module.exports = { createToday };
