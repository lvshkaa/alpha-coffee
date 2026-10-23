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

function createSupplies({ db, P, clean, locById }) {
  db.exec(SCHEMA);
  if (!P('SELECT COUNT(*) n FROM supplies').get().n) {
    DEFAULTS.forEach(([name, unit], i) => P('INSERT INTO supplies (name, unit, sort, created_at, created_by) VALUES (?,?,?,?,?)').run(name, unit, i, Date.now(), 'system'));
  }

  // список с состоянием по точке
  function list(loc) {
    const st = new Map(P('SELECT * FROM supply_state WHERE location_id = ?').all(loc).map(r => [r.supply_id, r]));
    return P('SELECT * FROM supplies WHERE active = 1 ORDER BY sort, id').all().map(s => {
      const r = st.get(s.id);
      return { id: s.id, name: s.name, unit: s.unit, level: r?.level || 'ok', qty: r?.qty ?? null, updatedAt: r?.updated_at || null, updatedBy: r?.updated_by || '' };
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
    const now = Date.now();
    P(`INSERT INTO supply_state (location_id, supply_id, level, qty, updated_at, updated_by) VALUES (?,?,?,?,?,?)
       ON CONFLICT(location_id, supply_id) DO UPDATE SET level = excluded.level, qty = excluded.qty, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .run(loc, id, level, qty, now, actor);
    P('INSERT INTO supply_log (at, location_id, supply_id, level, qty, actor) VALUES (?,?,?,?,?,?)').run(now, loc, id, level, qty, actor);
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
    return { now, often, total: P('SELECT COUNT(*) n FROM supplies WHERE active = 1').get().n };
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
    const m = p.match(/^\/api\/admin\/supplies\/(\d{1,9})$/);
    if (req.method === 'DELETE' && m) {
      P('UPDATE supplies SET active = 0 WHERE id = ?').run(+m[1]);
      return send(200, { ok: true }), true;
    }
    return false;
  }
  return { list, add, set, stats, staff, admin };
}

module.exports = { createSupplies };
