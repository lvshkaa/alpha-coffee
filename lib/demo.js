// Демо-данные для показа клиенту: заказы кофейни и шоурума за две недели, участники клуба, отзывы, расходники.
// Каждая созданная запись поимённо сохраняется в таблице demo_rows, и кнопка «Убрать демо-данные» удаляет только их
// (а не всё «похожее»): настоящие заказы и гости не пострадают, даже если их токен или номер случайно совпадёт с шаблоном.
// Телефоны демо-гостей из несуществующего диапазона +7 000…, остатки шоурума возвращаются ровно на то, что сняло демо.
// Включается только в демо-режиме (ALLOW_DEMO=1); на настоящих данных не используется.
const DAYS = 14;
const DAY = 86400e3;
const PHONE_PREFIX = '7000000'; // кода оператора 000 нет: с настоящим номером не совпадёт
const TOKEN_PREFIX = 'dede';
const NOTE = 'демо';

const NAMES = ['Айгерим', 'Данияр', 'Мадина', 'Алия', 'Ерлан', 'Динара', 'Нурлан', 'Асель', 'Тимур', 'Камила', 'Серик', 'Зарина'];
const GUESTS = ['Айдар', 'Софья', 'Руслан', 'Гульнара', 'Артём', 'Ксения', 'Бауыржан', 'Лейла', 'Максим', 'Томирис'];
const REVIEWS_GOOD = ['Очень вкусный латте, быстро приготовили', 'Уютно, красивая подача, обязательно вернусь', 'Лучший раф в городе', 'Заказала заранее, всё было готово к приходу', 'Нравится, что можно оплатить через Kaspi и не стоять в очереди', 'Десерты свежие, кофе отличный', ''];
const REVIEWS_BAD = ['Пришлось ждать дольше обычного', 'Кофе был остывший, хотелось бы горячее', 'Не хватило сиропа, который хотела'];
const REPLIES = ['Спасибо за отзыв! Будем рады видеть вас снова.', 'Благодарим! Передали команде.', 'Спасибо, что поделились. Учтём и станем лучше.'];

// генератор случайных чисел с фиксированным зерном: каждый раз получается одна и та же «красивая» картина
function rng(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function createDemo({ db, tx, tzH, locations, menuItems, club, legalVersion }) {
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  const dayStart = ts => Math.floor((ts + tzH * 3600e3) / DAY) * DAY - tzH * 3600e3;
  const hex = (prefix, i) => prefix + i.toString(16).padStart(8, '0'); // «dede0c…» кофейня, «dede05…» шоурум: только цифры и буквы a–f
  db.exec('CREATE TABLE IF NOT EXISTS demo_rows (kind TEXT NOT NULL, ref TEXT NOT NULL, PRIMARY KEY (kind, ref))');
  const mark = (kind, ref) => run('INSERT OR IGNORE INTO demo_rows (kind, ref) VALUES (?, ?)', kind, String(ref));
  const refs = kind => all('SELECT ref FROM demo_rows WHERE kind = ?', kind).map(r => r.ref);
  const count = kind => one('SELECT COUNT(*) n FROM demo_rows WHERE kind = ?', kind).n;

  const present = () => !!one('SELECT value FROM meta WHERE key = ?', 'demo_seeded_at');
  const status = () => ({ present: present(), seededAt: Number(one('SELECT value FROM meta WHERE key = ?', 'demo_seeded_at')?.value) || null,
    orders: count('order'), shopOrders: count('shop_order'),
    real: one('SELECT COUNT(*) n FROM orders').n + one('SELECT COUNT(*) n FROM shop_orders').n - count('order') - count('shop_order') });

  // false — демо-данных нет, удалять нечего
  function clear() {
    if (!present()) return false;
    tx(db, () => {
      const del = (sql, kind, conv = x => x) => { for (const r of refs(kind)) run(sql, conv(r)); };
      del('DELETE FROM reviews WHERE id = ?', 'review', Number);
      del('DELETE FROM bonus_tx WHERE customer_id = ?', 'customer', Number);
      del('DELETE FROM orders WHERE token = ?', 'order');
      del('DELETE FROM shop_orders WHERE token = ?', 'shop_order');
      del('DELETE FROM shop_moves WHERE id = ?', 'move', Number);
      del('DELETE FROM shop_waitlist WHERE id = ?', 'wait', Number);
      del('DELETE FROM supply_log WHERE id = ?', 'slog', Number);
      // отметку расходника убираем, только если с тех пор её никто не менял
      for (const r of refs('sstate')) { const [l, id] = r.split('|'); run('DELETE FROM supply_state WHERE location_id = ? AND supply_id = ? AND updated_by = ?', l, +id, NOTE); }
      // участника убираем, только если на него не ссылаются оставшиеся заказы
      for (const id of refs('customer').map(Number)) {
        if (one('SELECT 1 FROM orders WHERE customer_id = ?', id) || one('SELECT 1 FROM shop_orders WHERE customer_id = ?', id)) continue;
        run('DELETE FROM sessions WHERE customer_id = ?', id); run('DELETE FROM customers WHERE id = ?', id);
      }
      // остатки: возвращаем ровно то, что сняло демо, поэтому настоящие продажи после заполнения не затираются
      const bk = one('SELECT value FROM meta WHERE key = ?', 'demo_stock_backup');
      if (bk) for (const [id, v] of Object.entries(JSON.parse(bk.value))) if (v && typeof v.was === 'number') run('UPDATE shop_variants SET stock = MAX(0, stock + ?) WHERE id = ?', v.was - v.set, +id);
      run('DELETE FROM demo_rows');
      run("DELETE FROM meta WHERE key IN ('demo_seeded_at','demo_stock_backup')");
    });
    return true;
  }

  function seed() {
    if (present()) clear();
    const R = rng(20261024), pick = a => a[Math.floor(R() * a.length)], between = (a, b) => a + R() * (b - a);
    const loc = locations[0].id, now = Date.now(), sod = dayStart(now);
    const counts = { orders: 0, shopOrders: 0, customers: 0, reviews: 0 };
    const items = menuItems().filter(i => i.variants && i.variants.length && typeof i.variants[0].price === 'number');
    const popular = items.slice(0, Math.min(14, items.length));
    const variants = all("SELECT v.id, v.product_id, v.size, v.color, v.stock, p.name, p.price FROM shop_variants v JOIN shop_products p ON p.id = v.product_id WHERE p.active = 1");
    const HOURS = [[8, 1.2], [9, 2.4], [10, 2], [11, 1.3], [12, 1.8], [13, 2], [14, 1.4], [15, 1], [16, 1.1], [17, 1.6], [18, 1.8], [19, 1.3], [20, 0.8], [21, 0.4]];
    const hourWeight = HOURS.reduce((s, h) => s + h[1], 0);
    const pickHour = () => { let x = R() * hourWeight; for (const [h, w] of HOURS) { x -= w; if (x <= 0) return h; } return 9; };

    tx(db, () => {
      // участники клуба
      const cust = NAMES.map((name, i) => {
        const createdAt = now - Math.floor(between(3, 20)) * DAY;
        const id = Number(run('INSERT INTO customers (phone, name, bonus, created_at, consent_at, consent_version, marketing) VALUES (?,?,?,?,?,?,?)',
          PHONE_PREFIX + String(i + 1).padStart(4, '0'), name, 0, createdAt, createdAt, legalVersion || null, i % 3 === 0 ? 1 : 0).lastInsertRowid);
        mark('customer', id);
        return { id, name, phone: PHONE_PREFIX + String(i + 1).padStart(4, '0'), bonus: 0, createdAt };
      });
      counts.customers = cust.length;

      // события за две недели: и кофейня, и шоурум, по времени, чтобы баланс бонусов был честным
      const events = [];
      for (let d = DAYS - 1; d >= 0; d--) {
        const day = sod - d * DAY, dow = new Date(day + tzH * 3600e3).getUTCDay(), weekend = dow === 0 || dow === 6;
        const frac = d === 0 ? Math.min(1, Math.max(0.15, ((now - sod) / 3600e3 - 8) / 14)) : 1; // сегодня только то, что уже могло случиться
        const nCoffee = Math.round((16 + R() * 10 + (weekend ? 6 : 0) + (DAYS - d) * 0.3) * frac);
        for (let i = 0; i < nCoffee; i++) {
          const at = day + (pickHour() + R()) * 3600e3;
          if (at < now - 3 * 60e3) events.push({ kind: 'coffee', at });
        }
        const nShop = Math.round((4 + R() * 3 + (weekend ? 3 : 0)) * frac);
        for (let i = 0; i < nShop; i++) {
          const at = day + (10 + R() * 9.5) * 3600e3; // шоурум 10:00–20:00
          if (at < now - 3 * 60e3) events.push({ kind: R() < 0.62 ? 'store' : 'online', at });
        }
      }
      // несколько заказов «прямо сейчас»: на экране «Сегодня» всегда есть что показать в работе
      events.push({ kind: 'coffee', at: now - 9 * 60e3, force: 'new' }, { kind: 'coffee', at: now - 6 * 60e3, force: 'preparing' }, { kind: 'coffee', at: now - 3.5 * 60e3, force: 'ready' });
      events.sort((a, b) => a.at - b.at);

      const perDay = new Map();
      const num = (kind, at) => { const k = kind + dayStart(at); const n = (perDay.get(k) || 0) + 1; perDay.set(k, n); return n; };
      const adjust = (c, delta, reason, token, at) => { c.bonus += delta; run('INSERT INTO bonus_tx (customer_id, delta, reason, order_token, created_at) VALUES (?,?,?,?,?)', c.id, delta, reason, token, at); };
      const doneOrders = [];
      let ci = 0, si = 0;

      for (const ev of events) {
        const recent = now - ev.at; // возраст заказа
        const member = R() < 0.4 ? pick(cust) : null;
        if (member && member.createdAt > ev.at) continue; // участник ещё не вступил
        const name = member ? member.name : pick(GUESTS), phone = member ? member.phone : '77005559' + String(Math.floor(R() * 900) + 100);

        if (ev.kind === 'coffee') {
          const lines = []; let total = 0;
          for (let k = 0, n = R() < 0.3 ? 2 : 1; k < n; k++) {
            const it = R() < 0.7 ? pick(popular) : pick(items), vi = Math.floor(R() * it.variants.length), v = it.variants[vi], qty = R() < 0.15 ? 2 : 1;
            if (lines.some(l => l.id === it.id)) continue;
            lines.push({ id: it.id, v: vi, name: it.name, variant: v.label, qty, addons: [], addonIds: [], unit: v.price }); total += v.price * qty;
          }
          const token = hex(TOKEN_PREFIX + '0c', ++ci);
          let st = ev.force || 'done';
          if (ev.force) { /* задан явно */ } else if (recent < 4 * 60e3) st = 'new'; else if (recent < 9 * 60e3) st = R() < 0.5 ? 'preparing' : 'new'; else if (recent < 14 * 60e3) st = 'ready';
          else if (R() < 0.04) st = 'cancelled';
          // пара заказов уже ждёт дольше нормы: так видно предупреждение «заказы ждут»
          const prep = R() < 0.22 ? between(7.5, 12) : between(2.5, 6.5);
          const acceptedAt = ev.at + between(0.5, 2) * 60e3, readyAt = acceptedAt + prep * 60e3, doneAt = readyAt + between(0.5, 3) * 60e3;
          const online = R() < 0.5;
          const spend = member && member.bonus >= 300 && R() < 0.25 ? Math.min(member.bonus, Math.floor(total * 0.3 / 10) * 10) : 0;
          const payable = total - spend, cashback = member ? Math.floor(payable * club.cashbackPercent / 100) : 0;
          const paid = st === 'done' || (online && st !== 'cancelled') ? 1 : 0;
          run(`INSERT INTO orders (token, number, location_id, status, created_at, name, phone, comment, payment, paid, paid_at, items, total, bonus_used, payable, cashback, cashback_done, customer_id, consent_version, accepted_at, ready_at, done_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            token, num('c', ev.at), loc, st, Math.round(ev.at), name, phone, '', online ? 'online' : 'cash', paid, paid ? Math.round(online ? ev.at + 60e3 : doneAt) : null,
            JSON.stringify(lines), total, spend, payable, cashback, st === 'done' && member ? 1 : 0, member ? member.id : null, legalVersion || null,
            st === 'new' ? null : Math.round(acceptedAt), st === 'ready' || st === 'done' ? Math.round(readyAt) : null, st === 'done' ? Math.round(doneAt) : null);
          mark('order', token);
          if (member && spend) adjust(member, -spend, 'order', token, Math.round(ev.at));
          if (member && st === 'done' && cashback) adjust(member, cashback, 'cashback', token, Math.round(doneAt));
          if (st === 'cancelled' && member && spend) adjust(member, spend, 'refund', token, Math.round(ev.at + 60e3));
          counts.orders++;
          if (st === 'done') doneOrders.push({ token, at: ev.at, name, member });
        } else if (variants.length) {
          const lines = []; let total = 0;
          for (let k = 0, n = R() < 0.25 ? 2 : 1; k < n; k++) {
            const v = pick(variants);
            if (lines.some(l => l.variantId === v.id)) continue;
            lines.push({ variantId: v.id, productId: v.product_id, name: v.name, size: v.size, color: v.color, qty: 1, unit: v.price }); total += v.price;
          }
          const token = hex(TOKEN_PREFIX + '05', ++si), store = ev.kind === 'store';
          let st = 'done';
          if (!store && recent < 90 * 60e3) st = R() < 0.5 ? 'new' : 'packing'; else if (!store && R() < 0.05) st = 'cancelled';
          const payment = store ? pick(['card', 'kaspi', 'kaspi', 'cash']) : R() < 0.6 ? 'online' : 'cash';
          const spend = store && member && member.bonus >= 500 && R() < 0.3 ? Math.min(member.bonus, Math.floor(total * 0.25 / 10) * 10) : 0;
          const cashback = member ? Math.floor((total - spend) * (club.shopCashbackPercent ?? 3) / 100) : 0;
          const paid = store || st === 'done' || (payment === 'online' && st !== 'cancelled') ? 1 : 0;
          const delivery = !store && R() < 0.3 ? 'delivery' : 'pickup';
          run(`INSERT INTO shop_orders (token, number, channel, status, created_at, name, phone, comment, delivery, address, payment, paid, paid_at, items, total, done_at, consent_version, customer_id, bonus_used, cashback, cashback_done)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            token, num('s', ev.at), store ? 'store' : 'online', st, Math.round(ev.at), name, '+' + phone, '', delivery, delivery === 'delivery' ? 'г. Алматы, ул. Абая 10 (демо)' : '', payment, paid,
            paid ? Math.round(ev.at + 60e3) : null, JSON.stringify(lines), total, st === 'done' ? Math.round(ev.at + (store ? 0 : 3 * 3600e3)) : null, legalVersion || null,
            member ? member.id : null, spend, cashback, st === 'done' && member ? 1 : 0);
          mark('shop_order', token);
          if (st !== 'cancelled') for (const l of lines) mark('move', run('INSERT INTO shop_moves (at, variant_id, delta, reason, ref, note, actor) VALUES (?,?,?,?,?,?,?)', Math.round(ev.at), l.variantId, -l.qty, store ? 'store' : 'online', token, NOTE, NOTE).lastInsertRowid);
          if (member && spend) adjust(member, -spend, 'shop_spend', token, Math.round(ev.at));
          if (member && st === 'done' && cashback) adjust(member, cashback, 'shop_cashback', token, Math.round(ev.at + (store ? 0 : 3 * 3600e3)));
          counts.shopOrders++;
        }
      }
      for (const c of cust) run('UPDATE customers SET bonus = ? WHERE id = ?', Math.max(0, c.bonus), c.id);

      // бронь на примерку, которая скоро истекает, и ожидание размера
      if (variants.length >= 3) {
        const v = variants[0], token = hex(TOKEN_PREFIX + '05', ++si);
        run(`INSERT INTO shop_orders (token, number, channel, status, created_at, name, phone, comment, delivery, address, payment, paid, items, total, reserve_until, consent_version)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, token, num('s', now), 'online', 'new', now - 20 * 60e3, 'Динара', '+' + PHONE_PREFIX + '9001', '', 'pickup', '', 'reserve', 0,
          JSON.stringify([{ variantId: v.id, productId: v.product_id, name: v.name, size: v.size, color: v.color, qty: 1, unit: v.price }]), v.price, now + 2 * 3600e3, legalVersion || null);
        mark('shop_order', token);
        mark('move', run('INSERT INTO shop_moves (at, variant_id, delta, reason, ref, note, actor) VALUES (?,?,?,?,?,?,?)', now - 20 * 60e3, v.id, -1, 'online', token, NOTE, NOTE).lastInsertRowid);
        counts.shopOrders++;
      }
      // «докупить»: ходовые размеры почти закончились (остатки запоминаем, чтобы вернуть при очистке)
      const sold = all("SELECT variant_id, -SUM(delta) n FROM shop_moves WHERE id IN (SELECT CAST(ref AS INTEGER) FROM demo_rows WHERE kind = 'move') AND reason IN ('online','store') GROUP BY variant_id ORDER BY n DESC LIMIT 3");
      const backup = {};
      sold.forEach((s, i) => { const cur = one('SELECT stock FROM shop_variants WHERE id = ?', s.variant_id), set = Math.min(cur.stock, i === 0 ? 0 : 1); backup[s.variant_id] = { was: cur.stock, set }; run('UPDATE shop_variants SET stock = ? WHERE id = ?', set, s.variant_id); });
      run("INSERT OR REPLACE INTO meta (key, value) VALUES ('demo_stock_backup', ?)", JSON.stringify(backup));
      if (sold[0]) for (const [i, n] of ['Аружан', 'Мерей'].entries()) { const w = run('INSERT OR IGNORE INTO shop_waitlist (variant_id, name, phone, created_at) VALUES (?,?,?,?)', sold[0].variant_id, n, '+' + PHONE_PREFIX + '910' + i, now - (i + 1) * 3600e3); if (w.changes) mark('wait', w.lastInsertRowid); }

      // отзывы к выданным заказам кофейни старше дня; часть без ответа
      let r = 0;
      for (const o of doneOrders.filter(x => now - x.at > DAY)) {
        if (R() > 0.13) continue;
        const roll = R(), rating = roll < 0.6 ? 5 : roll < 0.85 ? 4 : roll < 0.95 ? 3 : roll < 0.98 ? 2 : 1;
        const text = rating >= 4 ? pick(REVIEWS_GOOD) : pick(REVIEWS_BAD);
        const reply = rating >= 4 ? (R() < 0.7 ? pick(REPLIES) : '') : (r % 3 === 0 ? '' : pick(REPLIES));
        mark('review', run('INSERT INTO reviews (order_token, customer_id, name, location_id, rating, text, status, reply, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
          o.token, o.member ? o.member.id : null, o.name, loc, rating, text, 'published', reply, Math.round(o.at + 2 * 3600e3)).lastInsertRowid);
        r++;
      }
      counts.reviews = r;

      // расходники: что-то закончилось, что-то на исходе; в журнале история, чтобы работала аналитика «что заканчивается чаще»
      const sup = n => one('SELECT id FROM supplies WHERE name LIKE ? AND active = 1', n + '%');
      const setSup = (n, level, qty) => { const s = sup(n); if (!s) return; run('INSERT OR REPLACE INTO supply_state (location_id, supply_id, level, qty, updated_at, updated_by) VALUES (?,?,?,?,?,?)', loc, s.id, level, qty, now - 3600e3, NOTE); mark('sstate', loc + '|' + s.id); };
      setSup('Стаканы 0,4', 'out', 0); setSup('Молоко', 'low', 6); setSup('Сиропы', 'low', 3);
      for (const [n, times] of [['Стаканы 0,4', 4], ['Молоко', 3], ['Сиропы', 2], ['Крышки', 2]]) {
        const s = sup(n); if (!s) continue;
        for (let i = 1; i <= times; i++) {
          const t = now - Math.floor(between(1, 12)) * DAY;
          mark('slog', run('INSERT INTO supply_log (at, location_id, supply_id, level, qty, actor) VALUES (?,?,?,?,?,?)', Math.round(t), loc, s.id, 'out', 0, NOTE).lastInsertRowid);
          mark('slog', run('INSERT INTO supply_log (at, location_id, supply_id, level, qty, actor) VALUES (?,?,?,?,?,?)', Math.round(t + between(3, 20) * 3600e3), loc, s.id, 'ok', 20, NOTE).lastInsertRowid);
        }
      }
      run("INSERT OR REPLACE INTO meta (key, value) VALUES ('demo_seeded_at', ?)", String(now));
    });
    return counts;
  }

  return { seed, clear, status, present };
}

module.exports = { createDemo };
