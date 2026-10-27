// Расходники кофейни (зерно, молоко, стаканы, крышки, ложки…): бариста отмечает остаток по своей точке — есть / мало / закончилось
// и, если хочет, количество. Каждое изменение пишется в журнал: по нему аналитика видит, что и как часто заканчивается.
const LEVELS = ['ok', 'low', 'out'];
const SCHEMA = `
CREATE TABLE IF NOT EXISTS supplies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS supply_state (
  location_id TEXT NOT NULL,
  supply_id INTEGER NOT NULL REFERENCES supplies(id),
  level TEXT NOT NULL DEFAULT 'ok',
  qty REAL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (location_id, supply_id)
);
CREATE TABLE IF NOT EXISTS supply_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  location_id TEXT NOT NULL,
  supply_id INTEGER NOT NULL,
  level TEXT NOT NULL,
  qty REAL,
  actor TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_supply_log_at ON supply_log(at);
`;
// список по умолчанию: бариста и владелец дополняют кнопкой «Добавить»
const DEFAULTS = [
  ['Зерно для эспрессо', 'кг'], ['Зерно для фильтра', 'кг'], ['Молоко', 'л'], ['Альтернативное молоко', 'л'], ['Сливки', 'л'],
  ['Стаканы 0,3', 'шт'], ['Стаканы 0,4', 'шт'], ['Крышки', 'шт'], ['Трубочки', 'шт'], ['Ложки и мешалки', 'шт'],
  ['Салфетки', 'уп'], ['Сахар в стиках', 'шт'], ['Сиропы', 'бут'], ['Пакеты с собой', 'шт']
];

// Нормы расхода по умолчанию: стакан по объёму, крышка, трубочка для холодных, зерно, молоко, сливки, сироп.
// Это стартовые значения: руководитель правит их в кабинете («Расходники» → «Нормы расхода»), правка заменяет норму напитка.
const COFFEE_G = { espresso: 0.009 }; // кг зерна; у остальных кофейных напитков двойная порция 0,018
const COFFEE = new Set(['espresso', 'americano', 'flatwhite', 'cappuccino', 'latte', 'raf', 'pumpkin-latte', 'pumpkin-raf', 'alpha-latte', 'lavender-raf',
  'rose-cappuccino', 'iceamericano', 'icelatte', 'bumble-orange', 'espresso-tonic', 'cherry-spice']);
const MILK = { cappuccino: 0.15, latte: 0.2, flatwhite: 0.12, 'pumpkin-latte': 0.2, 'alpha-latte': 0.2, 'rose-cappuccino': 0.15, icelatte: 0.15,
  cocoa: 0.25, 'hot-chocolate': 0.2, 'matcha-latte': 0.22, 'strawberry-matcha': 0.2, 'cherry-spice': 0.15 }; // литров на 0,3
const CREAM = { raf: 0.15, 'pumpkin-raf': 0.15, 'lavender-raf': 0.15 };
const SYRUP = new Set(['raf', 'pumpkin-latte', 'pumpkin-raf', 'cherry-spice', 'alpha-latte', 'lavender-raf', 'rose-cappuccino', 'mojito', 'strawberry-basil', 'mango-passion', 'tarragon']);
const SIZE = l => { const v = parseFloat(String(l || '').replace(',', '.')); return /л/.test(l) && v >= 1 ? 3 : v >= 0.5 ? 1.6 : v >= 0.4 ? 1.3 : v >= 0.3 ? 1 : v >= 0.25 ? 0.8 : 0.6; };
const CUP = l => { const v = parseFloat(String(l || '').replace(',', '.')); if (/л/.test(l) && v >= 1) return null; return v >= 0.5 ? 'Стаканы 0,5' : v >= 0.4 ? 'Стаканы 0,4' : 'Стаканы 0,3'; };
const LOW_AT = { 'Стаканы 0,3': 50, 'Стаканы 0,4': 50, 'Стаканы 0,5': 30, 'Крышки': 80, 'Трубочки': 40, 'Зерно для эспрессо': 1, 'Зерно для фильтра': 0.5,
  'Молоко': 3, 'Альтернативное молоко': 1, 'Сливки': 1, 'Сиропы': 1, 'Салфетки': 2, 'Пакеты с собой': 30, 'Ложки и мешалки': 50, 'Сахар в стиках': 50 };

function createSupplies({ db, P, clean, locById, menu, audit = () => {} }) {
  db.exec(SCHEMA);
  // учёт количества: порог «мало», журнал движений (расход, приход, пересчёт) и нормы расхода
  if (!db.prepare('PRAGMA table_info(supplies)').all().some(c => c.name === 'low_at')) db.exec('ALTER TABLE supplies ADD COLUMN low_at REAL');
  if (!db.prepare('PRAGMA table_info(orders)').all().some(c => c.name === 'supplies_done')) db.exec('ALTER TABLE orders ADD COLUMN supplies_done INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS supply_moves (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, location_id TEXT NOT NULL, supply_id INTEGER NOT NULL,
    delta REAL NOT NULL, reason TEXT NOT NULL, ref TEXT, actor TEXT NOT NULL DEFAULT '');
  CREATE INDEX IF NOT EXISTS idx_supply_moves_at ON supply_moves(at);
  CREATE TABLE IF NOT EXISTS supply_norms (item_id TEXT NOT NULL, variant INTEGER NOT NULL, supply_id INTEGER NOT NULL, amount REAL NOT NULL,
    PRIMARY KEY (item_id, variant, supply_id));`);
  if (!P('SELECT COUNT(*) n FROM supplies').get().n) {
    DEFAULTS.forEach(([name, unit], i) => P('INSERT INTO supplies (name, unit, sort, created_at, created_by) VALUES (?,?,?,?,?)').run(name, unit, i, Date.now(), 'system'));
  }
  // один раз: стакан 0,5 (чай) и пороги «мало» для стандартных позиций
  if (!P("SELECT 1 FROM meta WHERE key = 'supplies_v2'").get()) {
    if (!P('SELECT 1 FROM supplies WHERE lower(name) = lower(?)').get('Стаканы 0,5'))
      P('INSERT INTO supplies (name, unit, sort, created_at, created_by) VALUES (?,?,?,?,?)').run('Стаканы 0,5', 'шт', P('SELECT COALESCE(MAX(sort),0)+1 s FROM supplies').get().s, Date.now(), 'system');
    for (const [n, v] of Object.entries(LOW_AT)) P('UPDATE supplies SET low_at = ? WHERE lower(name) = lower(?) AND low_at IS NULL').run(v, n);
    P("INSERT INTO meta (key, value) VALUES ('supplies_v2', '1')").run();
  }
  const idByName = name => P('SELECT id FROM supplies WHERE lower(name) = lower(?) AND active = 1').get(name)?.id || null;
  const levelOf = (qty, lowAt) => (qty <= 0 ? 'out' : lowAt !== null && lowAt !== undefined && qty <= lowAt ? 'low' : 'ok');

  // норма по умолчанию для напитка и размера: [{ supplyId, amount }]
  function defaultNorms(item, v) {
    if (!item || item.category === 'food') return [];
    const label = item.variants?.[v]?.label || '', k = SIZE(label), out = [];
    const add = (name, amount) => { const id = idByName(name); if (id && amount > 0) out.push({ supplyId: id, amount: Math.round(amount * 1000) / 1000 }); };
    const cup = CUP(label);
    if (cup) { add(cup, 1); add('Крышки', 1); }
    if (item.category === 'iced' || item.category === 'lemonade') add('Трубочки', 1);
    if (COFFEE.has(item.id)) add('Зерно для эспрессо', COFFEE_G[item.id] || 0.018);
    if (MILK[item.id]) add('Молоко', MILK[item.id] * k);
    if (CREAM[item.id]) add('Сливки', CREAM[item.id] * k);
    if (SYRUP.has(item.id)) add('Сиропы', 0.02 * k);
    return out;
  }
  const ADDON_DEFAULT = { syrup: [['Сиропы', 0.02]], shot: [['Зерно для эспрессо', 0.009]] };
  // норма напитка: своя (заданная руководителем) или по умолчанию. Строка supply_id = 0 означает «ничего не списывать»
  function normsFor(itemId, v) {
    const rows = P('SELECT variant, supply_id, amount FROM supply_norms WHERE item_id = ? AND variant IN (?, -1)').all(itemId, v);
    const own = rows.some(r => r.variant === v) ? rows.filter(r => r.variant === v) : rows;
    if (own.length) return { custom: true, rows: own.filter(r => r.supply_id > 0).map(r => ({ supplyId: r.supply_id, amount: r.amount })) };
    if (String(itemId).startsWith('addon:')) {
      const def = ADDON_DEFAULT[String(itemId).slice(6)] || [];
      return { custom: false, rows: def.map(([n, a]) => ({ supplyId: idByName(n), amount: a })).filter(r => r.supplyId) };
    }
    return { custom: false, rows: defaultNorms(menu().get(itemId), v) };
  }

  // списать расходники по заказу (когда напиток готов). Вызывается внутри транзакции смены статуса
  function consume(order, at = Date.now(), actor = 'авто') {
    if (!order || order.supplies_done || !locById.has(order.location_id)) return 0;
    const sum = new Map(), plus = (id, a) => sum.set(id, (sum.get(id) || 0) + a);
    const milkId = idByName('Молоко'), altId = idByName('Альтернативное молоко');
    for (const l of JSON.parse(order.items || '[]')) {
      const q = Math.max(1, l.qty | 0), addons = l.addonIds || [];
      let rows = normsFor(l.id, l.v | 0).rows.map(r => ({ ...r }));
      // альтернативное молоко вместо обычного
      if (addons.includes('altmilk') && milkId && altId) rows = rows.map(r => (r.supplyId === milkId ? { ...r, supplyId: altId } : r));
      for (const r of rows) plus(r.supplyId, r.amount * q);
      for (const a of addons) for (const r of normsFor('addon:' + a, -1).rows) plus(r.supplyId, r.amount * q);
    }
    for (const [sid, amount] of sum) {
      if (!(amount > 0)) continue;
      P('INSERT INTO supply_moves (at, location_id, supply_id, delta, reason, ref, actor) VALUES (?,?,?,?,?,?,?)').run(at, order.location_id, sid, -amount, 'use', order.token, actor);
      const st = P('SELECT * FROM supply_state WHERE location_id = ? AND supply_id = ?').get(order.location_id, sid);
      if (!st || st.qty === null) continue; // количество не ведут: расход идёт только в аналитику
      const qty = Math.max(0, Math.round((st.qty - amount) * 1000) / 1000);
      const lowAt = P('SELECT low_at FROM supplies WHERE id = ?').get(sid)?.low_at ?? null;
      const level = levelOf(qty, lowAt);
      if (level !== st.level) {
        P('UPDATE supply_state SET qty = ?, level = ?, updated_at = ?, updated_by = ? WHERE location_id = ? AND supply_id = ?').run(qty, level, at, actor, order.location_id, sid);
        P('INSERT INTO supply_log (at, location_id, supply_id, level, qty, actor) VALUES (?,?,?,?,?,?)').run(at, order.location_id, sid, level, qty, actor);
      } else P('UPDATE supply_state SET qty = ? WHERE location_id = ? AND supply_id = ?').run(qty, order.location_id, sid);
    }
    P('UPDATE orders SET supplies_done = 1 WHERE token = ?').run(order.token);
    return sum.size;
  }

  // приход (+N) или пересчёт (=N): количество, уровень по порогу, запись в журналы
  function stock(loc, id, op, n, actor) {
    if (!locById.has(loc)) return { error: 'Выберите кофейню' };
    const sup = P('SELECT * FROM supplies WHERE id = ? AND active = 1').get(id);
    if (!sup) return { error: 'Позиция не найдена' };
    const v = Number(n);
    if (!Number.isFinite(v) || v < 0 || v > 1000000 || (op === 'in' && v === 0)) return { error: 'Некорректное количество' };
    const st = P('SELECT * FROM supply_state WHERE location_id = ? AND supply_id = ?').get(loc, id);
    const before = st && st.qty !== null ? st.qty : 0;
    const qty = Math.round((op === 'in' ? before + v : v) * 1000) / 1000, level = levelOf(qty, sup.low_at), now = Date.now();
    P(`INSERT INTO supply_state (location_id, supply_id, level, qty, updated_at, updated_by) VALUES (?,?,?,?,?,?)
       ON CONFLICT(location_id, supply_id) DO UPDATE SET level = excluded.level, qty = excluded.qty, updated_at = excluded.updated_at, updated_by = excluded.updated_by`).run(loc, id, level, qty, now, actor);
    P('INSERT INTO supply_moves (at, location_id, supply_id, delta, reason, ref, actor) VALUES (?,?,?,?,?,?,?)').run(now, loc, id, qty - before, op === 'in' ? 'in' : 'count', null, actor);
    if (!st || st.level !== level) P('INSERT INTO supply_log (at, location_id, supply_id, level, qty, actor) VALUES (?,?,?,?,?,?)').run(now, loc, id, level, qty, actor);
    return { ok: true, qty, level };
  }

  // список с состоянием по точке
  function list(loc) {
    const st = new Map(P('SELECT * FROM supply_state WHERE location_id = ?').all(loc).map(r => [r.supply_id, r]));
    return P('SELECT * FROM supplies WHERE active = 1 ORDER BY sort, id').all().map(s => {
      const r = st.get(s.id);
      return { id: s.id, name: s.name, unit: s.unit, level: r?.level || 'ok', qty: r?.qty ?? null, lowAt: s.low_at ?? null, updatedAt: r?.updated_at || null, updatedBy: r?.updated_by || '' };
    });
  }
  function add(body, actor) {
    const name = clean(body.name, 60), unit = clean(body.unit, 12);
    if (name.length < 2) return { error: 'Введите название' };
    const dup = P('SELECT id, active FROM supplies WHERE lower(name) = lower(?)').get(name);
    if (dup) { P('UPDATE supplies SET active = 1, unit = COALESCE(NULLIF(?, \'\'), unit) WHERE id = ?').run(unit, dup.id); return { id: dup.id }; }
    const sort = P('SELECT COALESCE(MAX(sort), 0) + 1 s FROM supplies').get().s;
    return { id: Number(P('INSERT INTO supplies (name, unit, sort, created_at, created_by) VALUES (?,?,?,?,?)').run(name, unit, sort, Date.now(), actor).lastInsertRowid) };
  }
  function set(loc, id, body, actor) {
    if (!locById.has(loc)) return { error: 'Выберите кофейню' };
    if (!P('SELECT 1 FROM supplies WHERE id = ? AND active = 1').get(id)) return { error: 'Позиция не найдена' };
    const level = LEVELS.includes(body.level) ? body.level : null;
    const qty = body.qty === null || body.qty === '' || body.qty === undefined ? null : Number(body.qty);
    if (!level) return { error: 'Неизвестный статус' };
    if (qty !== null && (!Number.isFinite(qty) || qty < 0 || qty > 100000)) return { error: 'Некорректное количество' };
    const prev = P('SELECT qty FROM supply_state WHERE location_id = ? AND supply_id = ?').get(loc, id);
    const now = Date.now();
    P(`INSERT INTO supply_state (location_id, supply_id, level, qty, updated_at, updated_by) VALUES (?,?,?,?,?,?)
       ON CONFLICT(location_id, supply_id) DO UPDATE SET level = excluded.level, qty = excluded.qty, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .run(loc, id, level, qty, now, actor);
    P('INSERT INTO supply_log (at, location_id, supply_id, level, qty, actor) VALUES (?,?,?,?,?,?)').run(now, loc, id, level, qty, actor);
    // бариста вписал количество: это пересчёт, его видно в журнале движений
    if (qty !== null && (!prev || prev.qty !== qty)) P('INSERT INTO supply_moves (at, location_id, supply_id, delta, reason, ref, actor) VALUES (?,?,?,?,?,?,?)').run(now, loc, id, qty - (prev && prev.qty !== null ? prev.qty : 0), 'count', null, actor);
    return { ok: true };
  }

  // для аналитики: что сейчас мало или закончилось, и как часто заканчивалось за период
  function stats(days, locId) {
    const since = Date.now() - days * 86400e3;
    const names = new Map(P('SELECT id, name, unit FROM supplies').all().map(s => [s.id, s]));
    const now = P(`SELECT st.* FROM supply_state st JOIN supplies s ON s.id = st.supply_id WHERE s.active = 1 AND st.level != 'ok'` + (locId ? ' AND st.location_id = ?' : '') + ' ORDER BY st.level DESC, st.updated_at')
      .all(...(locId ? [locId] : []))
      .map(r => ({ id: r.supply_id, name: names.get(r.supply_id)?.name || '?', unit: names.get(r.supply_id)?.unit || '', locationId: r.location_id, level: r.level, qty: r.qty, since: r.updated_at, by: r.updated_by }));
    const log = P('SELECT * FROM supply_log WHERE at >= ?' + (locId ? ' AND location_id = ?' : '') + ' ORDER BY at').all(since, ...(locId ? [locId] : []));
    // сколько раз заканчивалось и сколько в среднем ждали пополнения
    const by = new Map();
    const openOut = new Map();
    for (const r of log) {
      const key = r.location_id + ':' + r.supply_id;
      const s = by.get(r.supply_id) || { id: r.supply_id, name: names.get(r.supply_id)?.name || '?', outs: 0, lows: 0, waitMin: [] };
      if (r.level === 'out' && !openOut.has(key)) { s.outs++; openOut.set(key, r.at); }
      if (r.level === 'low') s.lows++;
      if (r.level === 'ok' && openOut.has(key)) { s.waitMin.push(Math.round((r.at - openOut.get(key)) / 60000)); openOut.delete(key); }
      by.set(r.supply_id, s);
    }
    const often = [...by.values()].filter(s => s.outs || s.lows)
      .map(s => ({ id: s.id, name: s.name, outs: s.outs, lows: s.lows, avgWaitMin: s.waitMin.length ? Math.round(s.waitMin.reduce((a, b) => a + b, 0) / s.waitMin.length) : null }))
      .sort((a, b) => b.outs - a.outs || b.lows - a.lows);
    const useRows = P("SELECT supply_id, -SUM(delta) used FROM supply_moves WHERE reason = 'use' AND at >= ?" + (locId ? ' AND location_id = ?' : '') + ' GROUP BY supply_id').all(since, ...(locId ? [locId] : []));
    const week = new Map(P("SELECT supply_id, -SUM(delta) used FROM supply_moves WHERE reason = 'use' AND at >= ?" + (locId ? ' AND location_id = ?' : '') + ' GROUP BY supply_id').all(Date.now() - 7 * 86400e3, ...(locId ? [locId] : [])).map(r => [r.supply_id, r.used]));
    const left = new Map(P('SELECT supply_id, SUM(qty) q, COUNT(qty) n FROM supply_state' + (locId ? ' WHERE location_id = ?' : '') + ' GROUP BY supply_id').all(...(locId ? [locId] : [])).map(r => [r.supply_id, r.n ? r.q : null]));
    const r3 = x => Math.round(x * 100) / 100;
    const usage = useRows.filter(r => r.used > 0).map(r => {
      const perDay = (week.get(r.supply_id) || 0) / 7, qty = left.has(r.supply_id) ? left.get(r.supply_id) : null;
      return { id: r.supply_id, name: names.get(r.supply_id)?.name || '?', unit: names.get(r.supply_id)?.unit || '', used: r3(r.used), perDay: r3(perDay), qty: qty === null ? null : r3(qty),
        daysLeft: qty !== null && perDay > 0 ? Math.floor(qty / perDay) : null };
    }).sort((a, b) => (a.daysLeft ?? 1e9) - (b.daysLeft ?? 1e9) || b.used - a.used);
    return { now, often, usage, total: P('SELECT COUNT(*) n FROM supplies WHERE active = 1').get().n };
  }

  // запросы бариста (после проверки входа); eff — точка смены, null у менеджера на все точки
  async function staff(req, p, send, me, eff, readBody) {
    if (!p.startsWith('/api/staff/supplies')) return false;
    const loc = eff || new URL(req.url, 'http://x').searchParams.get('loc') || '';
    if (req.method === 'GET' && p === '/api/staff/supplies') {
      if (!locById.has(loc)) return send(200, { locationId: null, items: [] }), true;
      return send(200, { locationId: loc, items: list(loc) }), true;
    }
    if (req.method === 'POST' && p === '/api/staff/supplies') {
      const r = add(await readBody(req), me.name);
      return send(r.error ? 400 : 201, r), true;
    }
    const m = p.match(/^\/api\/staff\/supplies\/(\d{1,9})$/);
    if (req.method === 'POST' && m) {
      const body = await readBody(req);
      const r = set(eff || String(body.locationId || ''), +m[1], body, me.name);
      return send(r.error ? 400 : 200, r), true;
    }
    return false;
  }
  // запросы владельца
  async function admin(req, p, send, url, readBody) {
    if (!p.startsWith('/api/admin/supplies')) return false;
    if (req.method === 'GET' && p === '/api/admin/supplies') {
      const days = Math.min(365, Math.max(1, +url.searchParams.get('days') || 7));
      const loc = url.searchParams.get('loc');
      return send(200, stats(days, locById.has(loc) ? loc : null)), true;
    }
    if (req.method === 'POST' && p === '/api/admin/supplies') {
      const r = add(await readBody(req), 'owner');
      return send(r.error ? 400 : 201, r), true;
    }
    // склад расходников по точке
    if (req.method === 'GET' && p === '/api/admin/supplies/stock') {
      const loc = url.searchParams.get('loc');
      if (!locById.has(loc)) return send(400, { error: 'Выберите кофейню' }), true;
      const week = new Map(P("SELECT supply_id, -SUM(delta) used FROM supply_moves WHERE reason = 'use' AND location_id = ? AND at >= ? GROUP BY supply_id").all(loc, Date.now() - 7 * 86400e3).map(r => [r.supply_id, r.used]));
      return send(200, list(loc).map(x => { const perDay = (week.get(x.id) || 0) / 7; return { ...x, perDay: Math.round(perDay * 100) / 100, daysLeft: x.qty !== null && perDay > 0 ? Math.floor(x.qty / perDay) : null }; })), true;
    }
    const sm = p.match(/^\/api\/admin\/supplies\/(\d{1,9})\/stock$/);
    if (req.method === 'POST' && sm) {
      const b = await readBody(req);
      const r = stock(String(b.locationId || ''), +sm[1], b.op === 'count' ? 'count' : 'in', b.qty, 'owner');
      if (!r.error) audit('owner', 'supply.' + (b.op === 'count' ? 'count' : 'in'), `${sm[1]}: ${b.qty}`, req);
      return send(r.error ? 400 : 200, r), true;
    }
    // нормы расхода: все напитки меню с текущими нормами (своими или по умолчанию)
    if (req.method === 'GET' && p === '/api/admin/supplies/norms') {
      const sup = P('SELECT id, name, unit FROM supplies WHERE active = 1 ORDER BY sort, id').all();
      const items = [...menu().values()].filter(i => i.variants && i.variants.length).map(i => ({ id: i.id, name: i.name, category: i.category,
        variants: i.variants.map((v, vi) => ({ label: v.label || '', ...normsFor(i.id, vi) })) }));
      const addons = Object.keys(ADDON_DEFAULT).concat(['altmilk']).map(a => ({ id: a, ...normsFor('addon:' + a, -1) }));
      return send(200, { supplies: sup, items, addons }), true;
    }
    if (req.method === 'PUT' && p === '/api/admin/supplies/norms') {
      const b = await readBody(req);
      const itemId = String(b.itemId || ''), v = Number.isInteger(b.variant) ? b.variant : -1;
      if (!(itemId.startsWith('addon:') ? ['addon:syrup', 'addon:shot'].includes(itemId) : menu().has(itemId))) return send(404, { error: 'Позиция меню не найдена' }), true;
      const rows = Array.isArray(b.rows) ? b.rows.slice(0, 20) : [];
      for (const r of rows) if (!P('SELECT 1 FROM supplies WHERE id = ? AND active = 1').get(r.supplyId | 0) || !(Number(r.amount) >= 0 && Number(r.amount) <= 1000)) return send(400, { error: 'Проверьте расходники и количества' }), true;
      P('DELETE FROM supply_norms WHERE item_id = ? AND variant = ?').run(itemId, v);
      const real = rows.filter(r => Number(r.amount) > 0);
      if (!real.length) P('INSERT INTO supply_norms (item_id, variant, supply_id, amount) VALUES (?,?,0,0)').run(itemId, v); // «ничего не списывать»
      for (const r of real) P('INSERT OR REPLACE INTO supply_norms (item_id, variant, supply_id, amount) VALUES (?,?,?,?)').run(itemId, v, r.supplyId | 0, Math.round(Number(r.amount) * 1000) / 1000);
      audit('owner', 'supply.norms', `${itemId} #${v}`, req);
      return send(200, normsFor(itemId, v < 0 ? 0 : v)), true;
    }
    if (req.method === 'DELETE' && p === '/api/admin/supplies/norms') {
      const b = await readBody(req);
      P('DELETE FROM supply_norms WHERE item_id = ? AND variant = ?').run(String(b.itemId || ''), Number.isInteger(b.variant) ? b.variant : -1);
      return send(200, { ok: true }), true;
    }
    const m = p.match(/^\/api\/admin\/supplies\/(\d{1,9})$/);
    // порог «мало» и название
    if (req.method === 'PATCH' && m) {
      const b = await readBody(req);
      if (b.lowAt !== undefined) {
        const v = b.lowAt === null || b.lowAt === '' ? null : Number(b.lowAt);
        if (v !== null && (!Number.isFinite(v) || v < 0 || v > 100000)) return send(400, { error: 'Некорректный порог' }), true;
        P('UPDATE supplies SET low_at = ? WHERE id = ?').run(v, +m[1]);
      }
      return send(200, { ok: true }), true;
    }
    if (req.method === 'DELETE' && m) {
      P('UPDATE supplies SET active = 0 WHERE id = ?').run(+m[1]);
      return send(200, { ok: true }), true;
    }
    return false;
  }
  return { list, add, set, stats, staff, admin, consume, stock, normsFor };
}

module.exports = { createSupplies };
