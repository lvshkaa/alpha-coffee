// Доверенные устройства персонала: когда владелец включает режим, бариста и продавцы входят только с одобренных
// планшетов и телефонов. Устройство проверяется ДО PIN, поэтому подбирать PIN из интернета бесполезно.
// Устройство узнаём по случайному коду, который браузер хранит у себя (localStorage) и шлёт в заголовке x-staff-device.

function createDevices({ db, P, sha, metaGet, metaSet, clientIp, limits, audit }) {
  db.exec(`CREATE TABLE IF NOT EXISTS staff_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    hash TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL DEFAULT '',
    ua TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    staff_name TEXT NOT NULL DEFAULT '',
    approved INTEGER NOT NULL DEFAULT 0,
    first_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL
  )`);
  if (!db.prepare('PRAGMA table_info(staff_devices)').all().some(c => c.name === 'net')) db.exec("ALTER TABLE staff_devices ADD COLUMN net TEXT NOT NULL DEFAULT ''");
  const MAX_PENDING = 30;   // всего неодобренных устройств в списке
  const PER_NET = 5;        // сколько из них может занимать одна подсеть
  // подсеть для лимита: IPv4 /24, IPv6 /64 (для мягкого лимита ещё и /48). Адрес приводим к единому виду, иначе одну сеть можно записать разными способами
  function subnet(ip, v6groups = 4) {
    let a = String(ip || '').toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
    const m4 = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (m4) a = m4[1];
    if (/^\d+\.\d+\.\d+\.\d+$/.test(a)) return a.split('.').slice(0, 3).map(n => +n).join('.');
    if (!a.includes(':')) return a;
    const [head, tail] = a.split('::');
    const h = head ? head.split(':') : [], t = tail === undefined ? [] : tail ? tail.split(':') : [];
    const groups = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
    return groups.slice(0, v6groups).map(g => parseInt(g || '0', 16).toString(16)).join(':');
  }
  const only = () => metaGet('staff_devices_only') === '1';
  const raw = req => { const d = String(req.headers['x-staff-device'] || ''); return /^[a-f0-9]{32}$/.test(d) ? d : null; };
  // короткий код, который сотрудник называет владельцу: совпадает с кодом в списке устройств
  const short = hash => hash.slice(0, 4).toUpperCase();
  function kind(ua) {
    const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
    const br = /Edg\//.test(ua) ? 'Edge' : /YaBrowser/.test(ua) ? 'Яндекс' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
    return [os, br].filter(Boolean).join(' · ') || 'Браузер';
  }

  // запомнить устройство при попытке входа (новые — не больше MAX_PENDING неодобренных, чтобы список не засоряли)
  function touch(req) {
    const d = raw(req); if (!d) return null;
    const hash = sha(d), now = Date.now(), ua = String(req.headers['user-agent'] || '').slice(0, 200);
    const row = P('SELECT * FROM staff_devices WHERE hash = ?').get(hash);
    if (row) { P('UPDATE staff_devices SET last_at = ?, ip = ?, ua = ? WHERE id = ?').run(now, clientIp(req), ua, row.id); return { ...row, last_at: now }; }
    // новые устройства: не больше 10 в час с адреса и 30 с подсети (/24 для IPv4, /64 для IPv6)
    const ip = clientIp(req), net = subnet(ip);
    if (limits.hit('devnew:' + ip, 3600e3, 10) || limits.hit('devnet:' + net, 3600e3, 30) || limits.hit('devnet48:' + subnet(ip, 3), 3600e3, 60)) return null;
    // у каждой подсети свои места: переполнить список и вытеснить чужой планшет нельзя.
    // Когда места подсети кончились, освобождается только её собственная старая запись (старше 10 минут, без входа по PIN);
    // если такой нет, новое устройство просто не записывается.
    if (P("SELECT COUNT(*) n FROM staff_devices WHERE approved = 0 AND net = ?").get(net).n >= PER_NET) {
      const gone = P("DELETE FROM staff_devices WHERE id = (SELECT id FROM staff_devices WHERE approved = 0 AND net = ? AND staff_name = '' AND first_at < ? ORDER BY first_at LIMIT 1)").run(net, now - 600e3).changes;
      if (!gone) return null;
    }
    // записи без входа по PIN живут сутки: забытые и чужие сами уходят из списка
    P("DELETE FROM staff_devices WHERE approved = 0 AND staff_name = '' AND first_at < ?").run(now - 86400e3);
    if (P('SELECT COUNT(*) n FROM staff_devices WHERE approved = 0').get().n >= MAX_PENDING) {
      // общий потолок: список не растёт, пока места не освободит явное превышение квоты.
      // Освобождается только старая запись без входа по PIN у подсети, которая заняла PER_NET мест и больше;
      // подсети в пределах квоты (в том числе с настоящим планшетом) не трогаются, при отсутствии таких — отказ
      const over = P("SELECT net FROM staff_devices WHERE approved = 0 GROUP BY net HAVING COUNT(*) >= ? ORDER BY COUNT(*) DESC").all(PER_NET).map(r => r.net);
      let gone = 0;
      for (const n of over) {
        gone = P("DELETE FROM staff_devices WHERE id = (SELECT id FROM staff_devices WHERE approved = 0 AND net = ? AND staff_name = '' AND first_at < ? ORDER BY first_at LIMIT 1)").run(n, now - 600e3).changes;
        if (gone) break;
      }
      if (!gone) return null;
    }
    const id = P('INSERT INTO staff_devices (hash, label, ua, ip, net, first_at, last_at) VALUES (?,?,?,?,?,?,?)').run(hash, kind(ua), ua, clientIp(req), net, now, now).lastInsertRowid;
    return P('SELECT * FROM staff_devices WHERE id = ?').get(id);
  }

  // перед проверкой PIN: можно ли входить с этого устройства. null — можно, иначе готовый ответ
  function gate(req) {
    const dev = touch(req);
    if (!only()) return null;
    if (dev && dev.approved) return null;
    if (limits.hit('devgate:' + clientIp(req), 300e3, 20)) return { status: 429, body: { error: 'Слишком много попыток. Подождите 5 минут.' } };
    audit('staff?', 'staff.device.blocked', dev ? short(dev.hash) : 'без кода', req);
    return { status: 403, body: { code: 'device', device: dev ? short(dev.hash) : '', error: 'Это устройство не одобрено для входа персонала' } };
  }
  // после удачного входа: кто пользуется устройством (владельцу проще узнать его в списке)
  function seen(req, name) { const d = raw(req); if (d) P('UPDATE staff_devices SET staff_name = ? WHERE hash = ?').run(String(name).slice(0, 60), sha(d)); }
  // на каждый запрос персонала: если режим включён, а устройство убрали из одобренных, сессия перестаёт работать
  const allowed = req => { if (!only()) return true; const d = raw(req); return !!d && !!P('SELECT 1 FROM staff_devices WHERE hash = ? AND approved = 1').get(sha(d)); };

  const list = () => P('SELECT id, hash, label, ip, staff_name, approved, first_at, last_at FROM staff_devices ORDER BY approved DESC, last_at DESC LIMIT 100').all()
    .map(({ hash, ...r }) => ({ ...r, code: short(hash), approved: !!r.approved }));

  async function admin(req, p, send, readBody) {
    if (!p.startsWith('/api/admin/devices')) return false;
    if (req.method === 'GET' && p === '/api/admin/devices') return send(200, { only: only(), devices: list() }), true;
    if (req.method === 'POST' && p === '/api/admin/devices/mode') {
      const on = (await readBody(req)).only === true;
      if (on && !P('SELECT 1 FROM staff_devices WHERE approved = 1').get()) return send(400, { error: 'Сначала одобрите хотя бы одно устройство, иначе персонал не сможет войти' }), true;
      metaSet('staff_devices_only', on ? '1' : null);
      audit('admin', on ? 'devices.only.on' : 'devices.only.off', '', req);
      return send(200, { only: on }), true;
    }
    const m = p.match(/^\/api\/admin\/devices\/(\d{1,9})$/);
    if (m && req.method === 'PATCH') {
      const b = await readBody(req), dev = P('SELECT * FROM staff_devices WHERE id = ?').get(+m[1]);
      if (!dev) return send(404, { error: 'Устройство не найдено' }), true;
      if (typeof b.approved === 'boolean') {
        if (!b.approved && only() && P('SELECT COUNT(*) n FROM staff_devices WHERE approved = 1').get().n <= 1 && dev.approved) return send(400, { error: 'Это последнее одобренное устройство. Сначала выключите режим «только одобренные»' }), true;
        P('UPDATE staff_devices SET approved = ? WHERE id = ?').run(b.approved ? 1 : 0, dev.id);
        audit('admin', b.approved ? 'device.approve' : 'device.revoke', short(dev.hash) + ' ' + dev.label, req);
      }
      if (typeof b.label === 'string' && b.label.trim()) P('UPDATE staff_devices SET label = ? WHERE id = ?').run(b.label.trim().slice(0, 40), dev.id);
      return send(200, { ok: true }), true;
    }
    if (m && req.method === 'DELETE') {
      const dev = P('SELECT * FROM staff_devices WHERE id = ?').get(+m[1]);
      if (dev && dev.approved && only() && P('SELECT COUNT(*) n FROM staff_devices WHERE approved = 1').get().n <= 1) return send(400, { error: 'Это последнее одобренное устройство. Сначала выключите режим «только одобренные»' }), true;
      P('DELETE FROM staff_devices WHERE id = ?').run(+m[1]);
      return send(200, { ok: true }), true;
    }
    return send(404, { error: 'Не найдено' }), true;
  }

  return { gate, seen, allowed, admin, only, subnet };
}

module.exports = { createDevices };
