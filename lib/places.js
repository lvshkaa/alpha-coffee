// Точки кофейни: базовые из data/locations.json плюс добавленные и изменённые руководителем в кабинете (таблица places).
// Новая точка сначала «Скоро открытие»: видна гостям, но заказы на неё не принимаются, пока руководитель её не откроет.
// Список точек в памяти (locations, locById) меняется на месте, поэтому все модули сразу видят новую точку.
const crypto = require('crypto');

const MAX_PLACES = 20;

function createPlaces({ db, P, locations, locById, clean, audit }) {
  db.exec('CREATE TABLE IF NOT EXISTS places (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at INTEGER NOT NULL)');
  const baseIds = new Set(locations.map(l => l.id));
  const apply = (id, data) => {
    let l = locById.get(id);
    if (l) Object.assign(l, data);
    else { l = { id, ...data }; locations.push(l); locById.set(id, l); }
    return l;
  };
  for (const r of P('SELECT id, data FROM places ORDER BY created_at').all()) apply(r.id, JSON.parse(r.data));

  const hhmm = v => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? String(v) : null);
  // ссылка только на 2GIS: https://2gis.kz/…, https://go.2gis.com/… (кнопка «Поделиться» в приложении)
  function link2gis(v) {
    const s = String(v || '').trim();
    if (!s) return '';
    try { const u = new URL(s); return u.protocol === 'https:' && /(^|\.)2gis\.(kz|ru|com)$/.test(u.hostname) ? u.href : null; } catch { return null; }
  }

  // проверка полей; partial — правка (можно передать только то, что меняется)
  function validate(b, partial) {
    const d = {};
    for (const k of ['address', 'address_kk', 'address_en', 'sub', 'sub_kk', 'sub_en']) if (b[k] !== undefined) d[k] = clean(b[k], 80);
    if (!partial || b.address !== undefined) if (!d.address || d.address.length < 3) return { error: 'Укажите адрес точки' };
    for (const k of ['open', 'close']) if (b[k] !== undefined || !partial) { const v = hhmm(b[k]); if (!v) return { error: 'Время в формате ЧЧ:ММ, например 08:00' }; d[k] = v; }
    if (b.link2gis !== undefined) { const v = link2gis(b.link2gis); if (v === null) return { error: 'Ссылка должна вести на 2GIS: 2gis.kz или go.2gis.com' }; d.link2gis = v; }
    if (b.status !== undefined || !partial) { const v = b.status === 'open' ? 'open' : b.status === 'soon' || !partial ? 'soon' : null; if (!v) return { error: 'Неизвестный статус' }; d.status = v; }
    if (b.soon !== undefined) d.soon = clean(b.soon, 60);
    return { data: d };
  }
  function save(id, data) {
    const prev = P('SELECT data, created_at FROM places WHERE id = ?').get(id);
    const merged = { ...(prev ? JSON.parse(prev.data) : {}), ...data };
    P('INSERT OR REPLACE INTO places (id, data, created_at) VALUES (?,?,?)').run(id, JSON.stringify(merged), prev ? prev.created_at : Date.now());
    return apply(id, data);
  }
  const view = l => ({ ...l, status: l.status || 'open', base: baseIds.has(l.id), orders: P('SELECT COUNT(*) n FROM orders WHERE location_id = ?').get(l.id).n });

  async function admin(req, p, send, readBody) {
    if (!p.startsWith('/api/admin/places')) return false;
    if (req.method === 'GET' && p === '/api/admin/places') return send(200, locations.map(view)), true;
    if (req.method === 'POST' && p === '/api/admin/places') {
      if (locations.length >= MAX_PLACES) return send(400, { error: 'Слишком много точек' }), true;
      const v = validate(await readBody(req), false);
      if (v.error) return send(400, { error: v.error }), true;
      if (v.data.close <= v.data.open) return send(400, { error: 'Время закрытия должно быть позже открытия' }), true;
      let id; do { id = 'p' + crypto.randomBytes(4).toString('hex'); } while (locById.has(id));
      const l = save(id, v.data);
      audit('admin', 'place.add', `${id} ${l.address} (${l.status})`, req);
      return send(201, view(l)), true;
    }
    const m = p.match(/^\/api\/admin\/places\/([a-z0-9-]{1,40})$/);
    if (!m) return send(404, { error: 'Не найдено' }), true;
    const cur = locById.get(m[1]);
    if (!cur) return send(404, { error: 'Точка не найдена' }), true;
    if (req.method === 'PATCH') {
      const v = validate(await readBody(req), true);
      if (v.error) return send(400, { error: v.error }), true;
      const open = v.data.open || cur.open, close = v.data.close || cur.close;
      if (close <= open) return send(400, { error: 'Время закрытия должно быть позже открытия' }), true;
      if (v.data.status === 'soon' && (cur.status || 'open') === 'open' && locations.filter(l => (l.status || 'open') === 'open').length <= 1)
        return send(400, { error: 'Это единственная работающая точка: её нельзя перевести в «Скоро открытие»' }), true;
      const l = save(cur.id, v.data);
      audit('admin', v.data.status && v.data.status !== (cur.status || 'open') ? 'place.' + v.data.status : 'place.edit', `${l.id} ${l.address}`, req);
      return send(200, view(l)), true;
    }
    // удалить можно только добавленную в кабинете точку, которая ещё не открывалась и без заказов
    if (req.method === 'DELETE') {
      if (baseIds.has(cur.id)) return send(400, { error: 'Основную точку удалить нельзя' }), true;
      if ((cur.status || 'open') !== 'soon' || view(cur).orders) return send(400, { error: 'Удалить можно только точку «Скоро открытие» без заказов' }), true;
      P('DELETE FROM places WHERE id = ?').run(cur.id);
      locations.splice(locations.indexOf(cur), 1); locById.delete(cur.id);
      audit('admin', 'place.delete', `${cur.id} ${cur.address}`, req);
      return send(200, { ok: true }), true;
    }
    return send(404, { error: 'Не найдено' }), true;
  }
  return { admin };
}

module.exports = { createPlaces };
