// Шоурум: каталог одежды, остатки по размерам и цветам, онлайн-заказы.
// Склад ведётся движениями (shop_moves): каждое изменение остатка записано с причиной. Остаток варианта = shop_variants.stock.
// Цены и наличие считает только сервер; при заказе товар сразу резервируется (остаток уменьшается), при отмене возвращается.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS shop_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL, name_kk TEXT NOT NULL DEFAULT '', name_en TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT 'tee',      -- силуэт для карточек без фото
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS shop_products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id TEXT NOT NULL REFERENCES shop_categories(id),
  name TEXT NOT NULL, name_kk TEXT NOT NULL DEFAULT '', name_en TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '', description_kk TEXT NOT NULL DEFAULT '', description_en TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL,
  old_price INTEGER,                       -- зачёркнутая цена для скидки
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS shop_variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES shop_products(id),
  size TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  color_hex TEXT NOT NULL DEFAULT '',
  stock INTEGER NOT NULL DEFAULT 0,
  UNIQUE (product_id, size, color)
);
-- фото храним в базе: попадают во внешнюю копию вместе с остальными данными (бесплатный хостинг стирает файлы)
CREATE TABLE IF NOT EXISTS shop_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES shop_products(id),
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
-- движения склада: receive приход · online заказ на сайте · store продажа в зале · cancel возврат отменённого · return возврат покупателя · writeoff списание · count инвентаризация
CREATE TABLE IF NOT EXISTS shop_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  variant_id INTEGER NOT NULL REFERENCES shop_variants(id),
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref TEXT,
  note TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_shop_moves_at ON shop_moves(at);
CREATE TABLE IF NOT EXISTS shop_orders (
  token TEXT PRIMARY KEY,
  number INTEGER NOT NULL,
  channel TEXT NOT NULL DEFAULT 'online',  -- online | store
  status TEXT NOT NULL,                    -- awaiting_payment | new | packing | ready | done | cancelled
  created_at INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  comment TEXT NOT NULL DEFAULT '',
  delivery TEXT NOT NULL DEFAULT 'pickup', -- pickup | delivery
  address TEXT NOT NULL DEFAULT '',
  payment TEXT NOT NULL,                   -- online | cash (при получении)
  paid INTEGER NOT NULL DEFAULT 0,
  paid_at INTEGER,
  expired INTEGER NOT NULL DEFAULT 0,
  pay_url TEXT,
  external_id TEXT,
  items TEXT NOT NULL,                     -- JSON: [{variantId, productId, name, size, color, qty, unit}]
  total INTEGER NOT NULL,
  done_at INTEGER,
  consent_version TEXT
);
CREATE INDEX IF NOT EXISTS idx_shop_orders_created ON shop_orders(created_at);
`;

const ERR = {
  needName: ['Укажите имя', 'Атыңызды жазыңыз', 'Please enter your name'],
  needPhone: ['Укажите телефон', 'Телефон нөміріңізді жазыңыз', 'Please enter your phone number'],
  needAddress: ['Укажите адрес доставки', 'Жеткізу мекенжайын жазыңыз', 'Please enter the delivery address'],
  emptyCart: ['Корзина пуста', 'Себет бос', 'Your cart is empty'],
  badItem: ['Некорректная позиция в корзине', 'Себеттегі позиция дұрыс емес', 'Invalid item in the cart'],
  noStock: ['«{name}» ({v}): осталось {n} шт.', '«{name}» ({v}): {n} дана қалды', '“{name}” ({v}): only {n} left'],
  needConsent: ['Подтвердите согласие с условиями', 'Шарттармен келісімді растаңыз', 'Please accept the terms to continue'],
  tooMany: ['Слишком много заказов, попробуйте позже', 'Тапсырыс тым көп, кейінірек қайталаңыз', 'Too many orders, please try again later'],
  payFail: ['Не удалось создать платёж. Выберите оплату при получении.', 'Төлем жасау мүмкін болмады. Алған кезде төлеуді таңдаңыз.', 'Could not create the payment. Choose payment on pickup.'],
  noOrder: ['Заказ не найден', 'Тапсырыс табылмады', 'Order not found'],
  noProduct: ['Товар не найден', 'Тауар табылмады', 'Product not found'],
  forbidden: ['Нет доступа', 'Рұқсат жоқ', 'No access'],
  noBonus: ['Бонусов недостаточно', 'Бонус жеткіліксіз', 'Not enough bonuses'],
  bonusLimit: ['Сегодня по карте уже было 3 списания бонусов. Оформите заказ без бонусов или попробуйте завтра.', 'Бүгін карта бойынша бонус 3 рет жұмсалды. Тапсырысты бонуссыз беріңіз немесе ертең қайталаңыз.', 'Bonuses have already been used 3 times on this card today. Order without bonuses or try tomorrow.']
};
const LANGS = ['ru', 'kk', 'en'];
const PAY_TTL = 15 * 60 * 1000;

function createShop({ db, tx, P, provider, clean, dayStart, baseUrl, langOf, readBody, limits, clientIp, legalVersion, dataDir, audit = () => {}, tzH = 5 }) {
  db.exec(SCHEMA);
  // поля, добавленные позже: страна производства и отметка «новая коллекция»
  for (const [col, def] of [['origin', "TEXT NOT NULL DEFAULT ''"], ['is_new', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!db.prepare('PRAGMA table_info(shop_products)').all().some(c => c.name === col)) db.exec(`ALTER TABLE shop_products ADD COLUMN ${col} ${def}`);
  }
  // бронь на примерку без оплаты: до какого времени держим вещи
  if (!db.prepare('PRAGMA table_info(shop_orders)').all().some(c => c.name === 'reserve_until')) db.exec('ALTER TABLE shop_orders ADD COLUMN reserve_until INTEGER');
  // кто из сотрудников провёл продажу в зале: продавец возвращает только свои
  if (!db.prepare('PRAGMA table_info(shop_orders)').all().some(c => c.name === 'sold_by_id')) db.exec('ALTER TABLE shop_orders ADD COLUMN sold_by_id INTEGER');
  // общий клуб с кофейней: участник, списанные бонусы и кэшбэк за покупку
  for (const [col, def] of [['customer_id', 'INTEGER'], ['bonus_used', 'INTEGER NOT NULL DEFAULT 0'], ['cashback', 'INTEGER NOT NULL DEFAULT 0'],
    ['cashback_done', 'INTEGER NOT NULL DEFAULT 0'], ['bonus_refunded', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!db.prepare('PRAGMA table_info(shop_orders)').all().some(c => c.name === col)) db.exec(`ALTER TABLE shop_orders ADD COLUMN ${col} ${def}`);
  }
  // скидка: сумма скидки и процент в заказе; total хранит сумму уже со скидкой
  for (const [col, def] of [['discount', 'INTEGER NOT NULL DEFAULT 0'], ['discount_pct', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!db.prepare('PRAGMA table_info(shop_orders)').all().some(c => c.name === col)) db.exec(`ALTER TABLE shop_orders ADD COLUMN ${col} ${def}`);
  }
  // Скидки шоурума: постоянная по сумме всех покупок клиентки и разовая за крупный чек; берётся большая из двух.
  // Настройки меняет владелец в кабинете (meta shop_loyalty).
  const LOYAL_DEFAULT = { tiers: [{ from: 300000, pct: 5 }, { from: 600000, pct: 10 }, { from: 1000000, pct: 15 }], check: { from: 100000, pct: 5 } };
  const loyalty = () => { try { const v = P("SELECT value FROM meta WHERE key = 'shop_loyalty'").get(); return v ? JSON.parse(v.value) : LOYAL_DEFAULT; } catch { return LOYAL_DEFAULT; } };
  // сколько клиентка уже купила: оплаченные или выданные, без отменённых (и возвращённых)
  const spentBy = id => (id ? P("SELECT COALESCE(SUM(total), 0) s FROM shop_orders WHERE customer_id = ? AND status NOT IN ('cancelled','awaiting_payment') AND (paid = 1 OR status = 'done')").get(id).s : 0);
  function loyalInfo(customerId) {
    const L = loyalty(), spent = spentBy(customerId);
    const tier = L.tiers.filter(t => spent >= t.from).sort((a, b) => b.pct - a.pct)[0] || null;
    const next = L.tiers.filter(t => t.pct > (tier ? tier.pct : 0)).sort((a, b) => a.from - b.from)[0] || null;
    return { spent, pct: tier ? tier.pct : 0, next: next ? { from: next.from, pct: next.pct, left: Math.max(0, next.from - spent) } : null };
  }
  // скидка на чек: сумма товаров, клиентка (если известна и ей можно доверять). Возвращает процент, сумму и вид скидки
  function discountFor(gross, customerId) {
    const L = loyalty(), loyal = customerId ? loyalInfo(customerId).pct : 0, check = gross >= L.check.from ? L.check.pct : 0;
    const pct = Math.max(loyal, check);
    return { pct, amount: Math.floor(gross * pct / 100), kind: pct === 0 ? null : loyal >= check ? 'loyal' : 'check' };
  }
  // клуб подключает app.js (setClub): { lookup, byPhone, view, adjustBonus, spendCheck, cashbackPercent, maxBonusPercent }
  let CLUB = null;
  const cashbackFor = sum => (CLUB ? Math.floor(sum * CLUB.cashbackPercent / 100) : 0);
  // «сообщить, когда появится размер»: продавец пишет клиентке в WhatsApp, когда вариант снова есть
  db.exec(`CREATE TABLE IF NOT EXISTS shop_waitlist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    variant_id INTEGER NOT NULL REFERENCES shop_variants(id),
    name TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    notified_at INTEGER,
    UNIQUE (variant_id, phone)
  )`);
  const RESERVE_TTL = 24 * 3600e3;
  // контакты и часы шоурума: data/showroom.json
  const INFO = JSON.parse(fs.readFileSync(path.join(dataDir, 'showroom.json'), 'utf8'));
  const ORIGINS = ['it', 'tr', 'kz', 'other'];
  const E = (req, key, vars) => {
    const i = Math.max(0, LANGS.indexOf(typeof req === 'string' ? req : langOf(req)));
    let m = ERR[key][i];
    for (const k in vars || {}) m = m.split('{' + k + '}').join(vars[k]);
    return m;
  };
  const tr = (row, field, lang) => (lang !== 'ru' && row[field + '_' + lang]) || row[field];

  // --- демо-каталог при первом запуске: владелец потом правит товары и остатки в кабинете ---
  if (!P('SELECT COUNT(*) n FROM shop_products').get().n) seedDemo();
  function seedDemo() {
    const demo = JSON.parse(fs.readFileSync(path.join(dataDir, 'shop-demo.json'), 'utf8'));
    const now = Date.now();
    tx(db, () => {
      demo.categories.forEach((c, i) => P('INSERT OR IGNORE INTO shop_categories (id, name, name_kk, name_en, icon, sort) VALUES (?,?,?,?,?,?)').run(c.id, c.name, c.name_kk, c.name_en, c.icon, i));
      demo.products.forEach((p, i) => {
        const { lastInsertRowid: pid } = P(`INSERT INTO shop_products (category_id, name, name_kk, name_en, description, description_kk, description_en, price, old_price, sort, created_at, origin, is_new)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(p.category, p.name, p.name_kk, p.name_en, p.description, p.description_kk, p.description_en, p.price, p.old_price ?? null, i, now, p.origin || '', p.new ? 1 : 0);
        for (const c of p.colors) for (const [si, size] of p.sizes.entries()) {
          // демо-остатки: разные по размерам, некоторые размеры закончились
          const stock = Math.max(0, (p.stock ?? 4) - Math.abs(si - 1) - (c.hex === p.colors.at(-1).hex && p.colors.length > 1 ? 1 : 0));
          const { lastInsertRowid: vid } = P('INSERT INTO shop_variants (product_id, size, color, color_hex, stock) VALUES (?,?,?,?,?)').run(pid, size, c.name, c.hex, stock);
          if (stock) P('INSERT INTO shop_moves (at, variant_id, delta, reason, note, actor) VALUES (?,?,?,?,?,?)').run(now, vid, stock, 'receive', 'демо-остатки', 'system');
        }
      });
    });
  }

  // --- каталог ---
  function catalog(lang) {
    const cats = P('SELECT * FROM shop_categories ORDER BY sort').all();
    const prods = P('SELECT * FROM shop_products WHERE active = 1 ORDER BY sort, id').all();
    const vars = P('SELECT v.* FROM shop_variants v JOIN shop_products p ON p.id = v.product_id WHERE p.active = 1').all();
    const photos = P('SELECT id, product_id FROM shop_photos ORDER BY sort, id').all();
    return {
      info: INFO,
      categories: cats.map(c => ({ id: c.id, name: tr(c, 'name', lang), icon: c.icon, count: prods.filter(p => p.category_id === c.id).length })),
      products: prods.map(p => {
        const vs = vars.filter(v => v.product_id === p.id);
        const colors = [...new Map(vs.map(v => [v.color, { name: v.color, hex: v.color_hex }])).values()];
        return {
          id: p.id, category: p.category_id, name: tr(p, 'name', lang), price: p.price, oldPrice: p.old_price, origin: p.origin, isNew: !!p.is_new,
          icon: cats.find(c => c.id === p.category_id)?.icon || 'tee',
          photo: photos.find(f => f.product_id === p.id)?.id || null,
          colors, sizes: [...new Set(vs.map(v => v.size))], sizesInStock: [...new Set(vs.filter(v => v.stock > 0).map(v => v.size))], inStock: vs.some(v => v.stock > 0), createdAt: p.created_at
        };
      })
    };
  }
  function product(id, lang) {
    const p = P('SELECT * FROM shop_products WHERE id = ? AND active = 1').get(id);
    if (!p) return null;
    const cat = P('SELECT * FROM shop_categories WHERE id = ?').get(p.category_id);
    return {
      id: p.id, category: p.category_id, categoryName: cat ? tr(cat, 'name', lang) : '', icon: cat?.icon || 'tee',
      name: tr(p, 'name', lang), description: tr(p, 'description', lang), price: p.price, oldPrice: p.old_price, origin: p.origin, isNew: !!p.is_new,
      photos: P('SELECT id FROM shop_photos WHERE product_id = ? ORDER BY sort, id').all(p.id).map(r => r.id),
      variants: P('SELECT id, size, color, color_hex, stock FROM shop_variants WHERE product_id = ? ORDER BY id').all(p.id)
        .map(v => ({ id: v.id, size: v.size, color: v.color, hex: v.color_hex, stock: v.stock }))
    };
  }

  // --- заказы ---
  const move = (variantId, delta, reason, ref, actor, note) =>
    P('INSERT INTO shop_moves (at, variant_id, delta, reason, ref, note, actor) VALUES (?,?,?,?,?,?,?)').run(Date.now(), variantId, delta, reason, ref ?? null, note ?? '', actor ?? '');

  function priceOrder(body, lang) {
    const name = clean(body.name, 60);
    const phone = String(body.phone || '').replace(/[^\d+]/g, '').slice(0, 20);
    const delivery = body.delivery === 'delivery' ? 'delivery' : 'pickup';
    const address = delivery === 'delivery' ? clean(body.address, 200) : '';
    if (!name) return { error: E(lang, 'needName') };
    if (phone.replace(/\D/g, '').length < 10) return { error: E(lang, 'needPhone') };
    if (delivery === 'delivery' && address.length < 5) return { error: E(lang, 'needAddress') };
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 30) return { error: E(lang, 'emptyCart') };
    const lines = [];
    let total = 0;
    for (const l of body.items) {
      const qty = (l && l.qty) | 0;
      const v = P('SELECT v.*, p.name, p.price, p.active FROM shop_variants v JOIN shop_products p ON p.id = v.product_id WHERE v.id = ?').get((l && l.variantId) | 0);
      if (!v || !v.active || qty < 1 || qty > 10 || lines.some(x => x.variantId === v.id)) return { error: E(lang, 'badItem') };
      total += v.price * qty;
      lines.push({ variantId: v.id, productId: v.product_id, name: v.name, size: v.size, color: v.color, qty, unit: v.price });
    }
    const payment = body.payment === 'online' && provider ? 'online' : body.payment === 'reserve' && delivery === 'pickup' ? 'reserve' : 'cash';
    // участник клуба (по номеру): кэшбэк начислится, когда заказ выдан. Бонусами онлайн не платят, только в зале по QR
    const member = CLUB ? CLUB.byPhone(phone) : null;
    return { order: { name, phone, comment: clean(body.comment, 300), delivery, address, items: lines, total, payment, customerId: member ? member.id : null, cashback: member ? cashbackFor(total) : 0 } };
  }

  // списать остатки под заказ; не хватает — ошибка, и транзакция откатывается целиком
  function reserve(order, token, reason, actor, lang) {
    for (const l of order.items) {
      const v = P('SELECT stock FROM shop_variants WHERE id = ?').get(l.variantId);
      if (v.stock < l.qty) throw new Error(E(lang, 'noStock', { name: l.name, v: [l.size, l.color].filter(Boolean).join(', '), n: v.stock }));
      P('UPDATE shop_variants SET stock = stock - ? WHERE id = ?').run(l.qty, l.variantId);
      move(l.variantId, -l.qty, reason, token, actor);
    }
  }
  function setStatus(token, status, by, why) {
    return tx(db, () => {
      const o = P('SELECT * FROM shop_orders WHERE token = ?').get(token);
      if (!o || o.status === status) return !!o;
      // отмена окончательная: иначе «отменить → выдать» возвращало бы бонусы и товар, а кэшбэк начислялся заново
      if (o.status === 'cancelled') return 'final';
      if (status === 'cancelled' && o.status !== 'cancelled') {
        for (const l of JSON.parse(o.items)) {
          P('UPDATE shop_variants SET stock = stock + ? WHERE id = ?').run(l.qty, l.variantId);
          move(l.variantId, l.qty, 'cancel', token, by || 'system', why || '');
        }
        if (why) P('UPDATE shop_orders SET comment = ? WHERE token = ?').run(('Возврат: ' + why + (by ? ' (' + by + ')' : '')).slice(0, 300), token);
        // отмена: списанные бонусы возвращаются, начисленный кэшбэк забираем назад
        if (CLUB && o.customer_id && o.bonus_used > 0 && !o.bonus_refunded) {
          CLUB.adjustBonus(o.customer_id, o.bonus_used, 'shop_refund', token);
          P('UPDATE shop_orders SET bonus_refunded = 1 WHERE token = ?').run(token);
        }
        if (CLUB && o.customer_id && o.cashback_done) {
          CLUB.adjustBonus(o.customer_id, -o.cashback, 'shop_cashback_back', token);
          P('UPDATE shop_orders SET cashback_done = 0 WHERE token = ?').run(token);
        }
      }
      // выдан или доставлен: кэшбэк участнику (онлайн-заказ только если оплачен)
      if (status === 'done' && CLUB && o.customer_id && o.cashback > 0 && !o.cashback_done && (o.paid || o.payment !== 'online')) {
        CLUB.adjustBonus(o.customer_id, o.cashback, 'shop_cashback', token);
        P('UPDATE shop_orders SET cashback_done = 1 WHERE token = ?').run(token);
      }
      P('UPDATE shop_orders SET status = ?, done_at = CASE WHEN ? = \'done\' THEN ? ELSE done_at END WHERE token = ?').run(status, status, Date.now(), token);
      return true;
    });
  }
  function markPaid(token) {
    const o = P('SELECT * FROM shop_orders WHERE token = ?').get(token);
    if (!o || o.paid) return !!o;
    // оплата пришла после отмены по таймауту: товар снова резервируем, если он ещё есть
    if (o.status === 'cancelled' && o.expired) {
      try {
        tx(db, () => {
          reserve({ items: JSON.parse(o.items) }, token, 'online', 'system', 'ru');
          P("UPDATE shop_orders SET status = 'new', expired = 0 WHERE token = ?").run(token);
          // при отмене бонусы вернулись гостье; заказ ожил, значит списываем их снова (баланс может уйти в минус, как в кофейне)
          if (CLUB && o.customer_id && o.bonus_used > 0 && o.bonus_refunded) {
            CLUB.adjustBonus(o.customer_id, -o.bonus_used, 'shop_spend', token);
            P('UPDATE shop_orders SET bonus_refunded = 0 WHERE token = ?').run(token);
          }
        });
      }
      catch (e) { console.error('Оплачен отменённый заказ шоурума, товара уже нет:', token, e.message); }
    } else if (o.status === 'awaiting_payment') P("UPDATE shop_orders SET status = 'new' WHERE token = ?").run(token);
    P('UPDATE shop_orders SET paid = 1, paid_at = ? WHERE token = ?').run(Date.now(), token);
    return true;
  }
  const publicOrder = o => ({
    kind: 'shop', number: o.number, status: o.status, name: o.name, items: JSON.parse(o.items), total: o.total,
    delivery: o.delivery, address: o.address, payment: o.payment, paid: !!o.paid, createdAt: o.created_at, phone: o.phone,
    payUrl: o.status === 'awaiting_payment' ? o.pay_url : undefined, reserveUntil: o.reserve_until || null,
    member: !!o.customer_id, cashback: o.cashback || 0, cashbackDone: !!o.cashback_done, bonusUsed: o.bonus_used || 0, payable: o.total - (o.bonus_used || 0), discount: o.discount || 0, discountPct: o.discount_pct || 0,
    info: INFO // адрес, часы и WhatsApp шоурума для экрана «заказ принят»
  });

  function maintenance() {
    for (const { token } of P("SELECT token FROM shop_orders WHERE payment = 'reserve' AND status IN ('new','packing','ready') AND reserve_until < ?").all(Date.now())) {
      setStatus(token, 'cancelled');
      P('UPDATE shop_orders SET expired = 1 WHERE token = ?').run(token);
    }
    for (const { token } of P("SELECT token FROM shop_orders WHERE status = 'awaiting_payment' AND created_at < ?").all(Date.now() - PAY_TTL)) {
      setStatus(token, 'cancelled');
      P('UPDATE shop_orders SET expired = 1 WHERE token = ?').run(token);
    }
  }

  // --- запросы гостей; true, если путь наш ---
  async function handle(req, res, p, send) {
    if (!p.startsWith('/api/shop/')) return false;
    const lang = langOf(req);
    if (req.method === 'GET' && p === '/api/shop/catalog') return send(200, catalog(lang)), true;
    const pm = p.match(/^\/api\/shop\/products\/(\d{1,9})$/);
    if (req.method === 'GET' && pm) {
      const r = product(+pm[1], lang);
      return send(r ? 200 : 404, r || { error: E(req, 'noProduct') }), true;
    }
    const ph = p.match(/^\/api\/shop\/photos\/(\d{1,9})$/);
    if (req.method === 'GET' && ph) {
      const r = P('SELECT mime, data FROM shop_photos WHERE id = ?').get(+ph[1]);
      if (!r) return send(404, { error: 'not found' }), true;
      // фото не меняется под тем же номером (замена = новое фото), поэтому кэшируем надолго
      res.writeHead(200, { 'Content-Type': r.mime, 'Content-Length': r.data.length, 'Cache-Control': 'public, max-age=2592000, immutable', 'X-Content-Type-Options': 'nosniff' });
      return res.end(Buffer.from(r.data)), true;
    }
    if (req.method === 'GET' && p === '/api/shop/loyalty') {
      const cust = CLUB ? CLUB.sessionCustomer(req) : null;
      const me = cust ? { ...loyalInfo(cust.id), verified: !!CLUB.canSpendOnline(cust) } : null;
      return send(200, { ...loyalty(), me }), true;
    }
    if (req.method === 'POST' && p === '/api/shop/orders') {
      if (limits.hit('shop-ip:' + clientIp(req), 600e3, 30)) return send(429, { error: E(req, 'tooMany') }), true;
      const body = await readBody(req);
      if (body.consent !== true) return send(400, { error: E(req, 'needConsent') }), true;
      const { order, error } = priceOrder(body, lang);
      if (error) return send(400, { error }), true;
      if (limits.hit('shop-phone:' + order.phone, 3600e3, 6)) return send(429, { error: E(req, 'tooMany') }), true;
      // скидка: за крупный чек всем; постоянной клиентке только с картой, подтверждённой на кассе (номер в форме можно ввести чужой)
      const sess = CLUB ? CLUB.sessionCustomer(req) : null, trusted = sess && CLUB.canSpendOnline(sess) ? sess : null;
      const disc = discountFor(order.total, trusted ? trusted.id : null);
      order.gross = order.total; order.discount = disc.amount; order.discountPct = disc.pct; order.total -= disc.amount;
      if (trusted && disc.kind === 'loyal') order.customerId = trusted.id;
      if (order.customerId) order.cashback = cashbackFor(order.total);
      // бонусы онлайн: только с карты, подтверждённой на кассе, до shopMaxBonusPercent заказа и не больше 3 списаний в сутки
      let spender = null;
      order.bonusUsed = 0;
      if (body.useBonus === true && CLUB && order.payment !== 'reserve') {
        const cust = CLUB.sessionCustomer(req);
        if (cust && CLUB.canSpendOnline(cust)) {
          const max = Math.min(cust.bonus, Math.floor(order.total * CLUB.maxBonusPercent / 100));
          if (max > 0) {
            if (CLUB.spendCheck(cust.id)) return send(400, { error: E(req, 'bonusLimit') }), true;
            spender = cust; order.bonusUsed = max; order.customerId = cust.id; order.cashback = cashbackFor(order.total - max);
          }
        }
      }
      const token = crypto.randomBytes(9).toString('hex');
      const now = Date.now();
      try {
        tx(db, () => {
          const number = P('SELECT COUNT(*) n FROM shop_orders WHERE created_at >= ?').get(dayStart(now)).n + 1;
          reserve(order, token, 'online', 'guest', lang);
          if (spender) {
            if (P('SELECT bonus FROM customers WHERE id = ?').get(spender.id).bonus < order.bonusUsed) throw new Error(E(lang, 'noBonus'));
            CLUB.adjustBonus(spender.id, -order.bonusUsed, 'shop_spend', token);
          }
          P(`INSERT INTO shop_orders (token, number, channel, status, created_at, name, phone, comment, delivery, address, payment, items, total, consent_version, reserve_until, customer_id, cashback, bonus_used, discount, discount_pct)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(token, number, 'online', order.payment === 'online' ? 'awaiting_payment' : 'new', now,
            order.name, order.phone, order.comment, order.delivery, order.address, order.payment, JSON.stringify(order.items), order.total, legalVersion,
            order.payment === 'reserve' ? now + RESERVE_TTL : null, order.customerId, order.cashback, order.bonusUsed, order.discount, order.discountPct);
        });
      } catch (e) { return send(400, { error: e.message }), true; }
      let payUrl;
      if (order.payment === 'online') {
        try {
          const pay = await provider.createPayment({ token, number: 0, total: order.total - order.bonusUsed, grossTotal: order.total, name: order.name, phone: order.phone, items: order.items }, { baseUrl: baseUrl(req) });
          if (!/^(https:\/\/|\/[^/])/.test(String(pay.url || ''))) throw new Error('недопустимая ссылка оплаты');
          // демо-оплата общая с кофейней: kind=shop говорит странице оплаты, куда вернуть гостя
          payUrl = provider.name === 'mock' ? pay.url + '&kind=shop' : pay.url;
          P('UPDATE shop_orders SET pay_url = ?, external_id = ? WHERE token = ?').run(payUrl, pay.externalId || null, token);
        } catch (e) {
          console.error('Ошибка создания платежа шоурума:', e.message);
          setStatus(token, 'cancelled');
          return send(502, { error: E(req, 'payFail') }), true;
        }
      }
      return send(201, { token, number: P('SELECT number FROM shop_orders WHERE token = ?').get(token).number, payUrl }), true;
    }
    if (req.method === 'POST' && p === '/api/shop/waitlist') {
      if (limits.hit('shop-wait:' + clientIp(req), 3600e3, 20)) return send(429, { error: E(req, 'tooMany') }), true;
      const b = await readBody(req);
      const phone = String(b.phone || '').replace(/[^\d+]/g, '').slice(0, 20);
      if (phone.replace(/\D/g, '').length < 10) return send(400, { error: E(req, 'needPhone') }), true;
      if (b.consent !== true) return send(400, { error: E(req, 'needConsent') }), true;
      const v = P('SELECT v.id FROM shop_variants v JOIN shop_products p ON p.id = v.product_id WHERE v.id = ? AND p.active = 1').get((b.variantId | 0));
      if (!v) return send(400, { error: E(req, 'badItem') }), true;
      P('INSERT INTO shop_waitlist (variant_id, name, phone, created_at) VALUES (?,?,?,?) ON CONFLICT(variant_id, phone) DO UPDATE SET notified_at = NULL, created_at = excluded.created_at, name = excluded.name').run(v.id, clean(b.name, 60), phone, Date.now());
      return send(201, { ok: true }), true;
    }
    const om = p.match(/^\/api\/shop\/orders\/([a-f0-9]{8,40})$/);
    if (req.method === 'GET' && om) {
      const o = P('SELECT * FROM shop_orders WHERE token = ?').get(om[1]);
      return send(o ? 200 : 404, o ? publicOrder(o) : { error: E(req, 'noOrder') }), true;
    }
    return false;
  }

  // ================= кабинет владельца: товары, склад, продажи в зале, заказы =================
  const STATUSES = ['new', 'packing', 'ready', 'done', 'cancelled'];
  const REASONS = ['receive', 'writeoff', 'return', 'count'];
  const PAYS = ['cash', 'card', 'kaspi'];
  const hex = h => (/^#[0-9a-f]{6}$/i.test(String(h || '')) ? String(h).toLowerCase() : '');
  const int = (v, min, max) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= min && n <= max ? n : null; };
  const slug = s => String(s).toLowerCase().replace(/[^a-z0-9а-яёәғқңөұүһі]+/gi, '-').replace(/^-|-$/g, '').slice(0, 30) || 'cat';

  function adminProducts() {
    const vars = P('SELECT * FROM shop_variants ORDER BY id').all();
    const photos = P('SELECT id, product_id FROM shop_photos ORDER BY sort, id').all();
    const sold = new Map(P("SELECT variant_id, -SUM(delta) n FROM shop_moves WHERE reason IN ('online','store','cancel') AND at >= ? GROUP BY variant_id").all(Date.now() - 30 * 86400e3).map(r => [r.variant_id, r.n]));
    return {
      categories: P('SELECT * FROM shop_categories ORDER BY sort').all(),
      products: P('SELECT * FROM shop_products ORDER BY active DESC, sort, id').all().map(p => ({
        id: p.id, category: p.category_id, name: p.name, name_kk: p.name_kk, name_en: p.name_en,
        description: p.description, description_kk: p.description_kk, description_en: p.description_en,
        price: p.price, oldPrice: p.old_price, active: !!p.active, origin: p.origin, isNew: !!p.is_new,
        photos: photos.filter(f => f.product_id === p.id).map(f => f.id),
        variants: vars.filter(v => v.product_id === p.id).map(v => ({ id: v.id, size: v.size, color: v.color, hex: v.color_hex, stock: v.stock, sold30: sold.get(v.id) || 0 }))
      }))
    };
  }
  function productFields(b, partial) {
    const f = {};
    if (!partial || b.name !== undefined) { f.name = clean(b.name, 80); if (f.name.length < 2) return { error: 'Введите название' }; }
    for (const k of ['name_kk', 'name_en']) if (!partial || b[k] !== undefined) f[k] = clean(b[k], 80);
    for (const k of ['description', 'description_kk', 'description_en']) if (!partial || b[k] !== undefined) f[k] = String(b[k] ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 1500);
    if (!partial || b.price !== undefined) { f.price = int(b.price, 1, 10000000); if (f.price === null) return { error: 'Укажите цену' }; }
    if (b.oldPrice !== undefined) f.old_price = b.oldPrice === null || b.oldPrice === '' ? null : int(b.oldPrice, 1, 10000000);
    if (!partial || b.category !== undefined) { if (!P('SELECT 1 FROM shop_categories WHERE id = ?').get(String(b.category))) return { error: 'Выберите раздел' }; f.category_id = String(b.category); }
    if (b.active !== undefined) f.active = b.active ? 1 : 0;
    if (b.origin !== undefined) f.origin = ORIGINS.includes(b.origin) ? b.origin : '';
    if (b.isNew !== undefined) f.is_new = b.isNew ? 1 : 0;
    return { f };
  }
  function addVariant(pid, v) {
    const size = clean(v.size, 12), color = clean(v.color, 30);
    if (!size && !color) return { error: 'Укажите размер или цвет' };
    if (P('SELECT 1 FROM shop_variants WHERE product_id = ? AND size = ? AND color = ?').get(pid, size, color)) return { error: `Вариант ${[color, size].filter(Boolean).join(' / ')} уже есть` };
    return { id: Number(P('INSERT INTO shop_variants (product_id, size, color, color_hex, stock) VALUES (?,?,?,?,0)').run(pid, size, color, hex(v.hex)).lastInsertRowid) };
  }
  // изменение остатка вручную: приход, списание, возврат покупателя, инвентаризация (count = сколько есть фактически)
  function adjust(b, actor) {
    const v = P('SELECT * FROM shop_variants WHERE id = ?').get(int(b.variantId, 1, 1e9) ?? 0);
    if (!v) return { error: 'Вариант не найден' };
    if (!REASONS.includes(b.reason)) return { error: 'Неизвестная операция' };
    const n = int(b.qty, 0, 100000);
    if (n === null || (b.reason !== 'count' && n === 0)) return { error: 'Укажите количество' };
    const delta = b.reason === 'count' ? n - v.stock : b.reason === 'writeoff' ? -n : n;
    if (v.stock + delta < 0) return { error: `На складе только ${v.stock} шт.` };
    tx(db, () => {
      P('UPDATE shop_variants SET stock = stock + ? WHERE id = ?').run(delta, v.id);
      move(v.id, delta, b.reason, null, actor, clean(b.note, 120));
    });
    return { ok: true, stock: v.stock + delta };
  }
  // продажа в зале: сразу выдана и оплачена, остатки списываются
  function storeSale(b, actor, actorId) {
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 40) return { error: 'Добавьте товары в чек' };
    const payment = PAYS.includes(b.payment) ? b.payment : null;
    if (!payment) return { error: 'Выберите способ оплаты' };
    const lines = []; let total = 0;
    for (const l of b.items) {
      const qty = int(l && l.qty, 1, 50);
      const v = P('SELECT v.*, p.name, p.price FROM shop_variants v JOIN shop_products p ON p.id = v.product_id WHERE v.id = ?').get(int(l && l.variantId, 1, 1e9) ?? 0);
      if (!v || !qty || lines.some(x => x.variantId === v.id)) return { error: 'Некорректная позиция в чеке' };
      // скидка продавца в зале: цена за штуку не выше цены каталога
      const unit = l.unit === undefined ? v.price : int(l.unit, 0, v.price);
      if (unit === null) return { error: 'Цена в чеке не может быть выше цены каталога' };
      total += unit * qty;
      lines.push({ variantId: v.id, productId: v.product_id, name: v.name, size: v.size, color: v.color, qty, unit });
    }
    // клуб: участница по QR (начислить и списать) или по номеру (только начислить)
    let member = null, byQr = false, bonusUsed = 0;
    if (b.club) {
      const f = CLUB && CLUB.lookup(b.club);
      if (!f) return { error: 'Участник клуба не найден' };
      member = f.c; byQr = f.byQr;
    }
    // скидка постоянной клиентке (по QR или номеру: продавец видит клиентку) или за крупный чек; бонусы считаются уже от суммы со скидкой
    const gross = total, disc = discountFor(gross, member ? member.id : null);
    total = gross - disc.amount;
    if (Number(b.useBonus) > 0) {
      if (!member || !byQr) return { error: 'Списать бонусы можно только по QR с телефона гостя' };
      const max = Math.min(member.bonus, Math.floor(total * CLUB.maxBonusPercent / 100));
      bonusUsed = int(b.useBonus, 1, max);
      if (!bonusUsed) return { error: `Можно списать до ${Math.max(0, max)} бонусов` };
      const why = CLUB.spendCheck(member.id);
      if (why) return { error: why };
    }
    const cashback = member ? cashbackFor(total - bonusUsed) : 0;
    const token = crypto.randomBytes(9).toString('hex'), now = Date.now();
    try {
      tx(db, () => {
        const number = P('SELECT COUNT(*) n FROM shop_orders WHERE created_at >= ?').get(dayStart(now)).n + 1;
        reserve({ items: lines }, token, 'store', actor, 'ru');
        P(`INSERT INTO shop_orders (token, number, channel, status, created_at, name, phone, payment, paid, paid_at, items, total, done_at, customer_id, bonus_used, cashback, cashback_done, sold_by_id, discount, discount_pct)
           VALUES (?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?)`).run(token, number, 'store', 'done', now, clean(b.name, 60) || (member ? member.name || '' : ''),
          String(b.phone || '').replace(/[^\d+]/g, '').slice(0, 20) || (member ? member.phone : ''), payment, now, JSON.stringify(lines), total, now,
          member ? member.id : null, bonusUsed, cashback, member ? 1 : 0, actorId ?? null, disc.amount, disc.pct);
        if (bonusUsed) CLUB.adjustBonus(member.id, -bonusUsed, 'shop_spend', token);
        if (cashback) CLUB.adjustBonus(member.id, cashback, 'shop_cashback', token);
      });
    } catch (e) { return { error: e.message }; }
    const left = member ? P('SELECT bonus FROM customers WHERE id = ?').get(member.id).bonus : null;
    return { token, gross, discount: disc.amount, discountPct: disc.pct, discountKind: disc.kind, total, bonusUsed, toPay: total - bonusUsed, cashback, bonus: left };
  }
  // ---- возврат продажи в зале ----
  // Продажи в зале за последние дни (для списка «Последние продажи»): продавцу 48 часов, владельцу до 90 дней
  function storeSales(days, sellerId) {
    // загруженная история в список не попадает (у неё нет автора), продавцу видны только свои продажи
    return P("SELECT * FROM shop_orders WHERE channel = 'store' AND created_at >= ? AND NOT (sold_by_id IS NULL AND comment LIKE 'import:%') AND (? IS NULL OR sold_by_id = ?) ORDER BY created_at DESC LIMIT 100").all(Date.now() - days * 86400e3, sellerId ?? null, sellerId ?? null)
      .map(o => ({ token: o.token, number: o.number, createdAt: o.created_at, status: o.status, payment: o.payment, items: JSON.parse(o.items), total: o.total,
        bonusUsed: o.bonus_used || 0, member: !!o.customer_id, comment: o.status === 'cancelled' ? o.comment : '' }));
  }
  const RETURN_WINDOW_SELLER = 48 * 3600e3;
  function returnSale(token, by, role, why, req, actorId) {
    const o = P("SELECT * FROM shop_orders WHERE token = ? AND channel = 'store'").get(token);
    if (!o) return { status: 404, error: 'Продажа не найдена' };
    if (o.status === 'cancelled') return { status: 409, error: 'Эта продажа уже возвращена' };
    if (role === 'seller' && (o.sold_by_id === null || o.sold_by_id !== actorId)) return { status: 403, error: 'Продавец может вернуть только свою продажу. Позовите руководителя.' };
    if (role === 'seller' && Date.now() - o.created_at > RETURN_WINDOW_SELLER) return { status: 403, error: 'Продавец может вернуть продажу в течение 48 часов. Позовите руководителя.' };
    const reason = clean(why, 120).replace(/^import:/i, '');
    if (reason.length < 3) return { status: 400, error: 'Укажите причину возврата' };
    setStatus(token, 'cancelled', by, reason);
    audit(by, 'shop.sale.return', `№${o.number} на ${o.total} ₸: ${reason}`, req);
    return { status: 200, body: { ok: true, total: o.total, bonusBack: o.bonus_used || 0, cashbackBack: o.cashback_done ? o.cashback : 0 } };
  }

  // ---- история продаж из 1С ----
  // Каждая строка выгрузки — отдельная продажа в зале с датой из файла. Остатки склада не меняются (их задаёт загрузка остатков),
  // но движения записываются, чтобы «ходовые», «докупить» и «лежит без движения» учитывали прошлые продажи.
  const HIST_MAX = 20000;
  function table(text) {
    const rows = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (rows.length < 2) return { error: 'Файл пустой: нужна строка заголовков и хотя бы одна строка продажи' };
    if (rows.length > HIST_MAX + 1) return { error: 'Слишком много строк: до ' + HIST_MAX + ' за раз. Разделите файл по периодам.' };
    const count = ch => rows[0].split(ch).length - 1;
    const sep = ['\t', ';', ','].reduce((a, b) => (count(b) > count(a) ? b : a));
    const split = line => { const out = []; let cur = '', q = false; for (const ch of line) { if (ch === '"') q = !q; else if (ch === sep && !q) { out.push(cur.trim()); cur = ''; } else cur += ch; } out.push(cur.trim()); return out; };
    return { head: split(rows[0]).map(h => h.toLowerCase()), lines: rows.slice(1).map(split) };
  }
  const num = v => { const n = Number(String(v || '').replace(/[\s\u00a0]/g, '').replace(',', '.').replace(/[^\d.\-]/g, '')); return Number.isFinite(n) ? n : NaN; };
  function parseDate(v) {
    const s = String(v || '').trim();
    let m = s.match(/(\d{1,2})[./](\d{1,2})[./](\d{2,4})(?:\D+(\d{1,2}):(\d{2}))?/), y, mo, d, h = 12, mi = 0;
    if (m) { d = +m[1]; mo = +m[2]; y = +m[3]; if (y < 100) y += 2000; if (m[4] !== undefined) { h = +m[4]; mi = +m[5]; } }
    else if ((m = s.match(/(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2}))?/))) { y = +m[1]; mo = +m[2]; d = +m[3]; if (m[4] !== undefined) { h = +m[4]; mi = +m[5]; } }
    else return null;
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
    const utc = new Date(Date.UTC(y, mo - 1, d, h, mi));
    if (utc.getUTCDate() !== d || utc.getUTCMonth() !== mo - 1) return null; // 31.02 и подобных дат не бывает
    const ts = utc.getTime() - tzH * 3600e3; // время в файле местное
    return ts > Date.now() || y < 2015 ? null : ts;
  }
  const payOf = v => { const s = String(v || '').toLowerCase(); return /kaspi|каспи/.test(s) ? 'kaspi' : /карт|card|терминал/.test(s) ? 'card' : 'cash'; };

  function importHistory(text, actor, createMissing) {
    const t = table(text);
    if (t.error) return { error: t.error };
    const col = names => t.head.findIndex(h => names.some(n => h.startsWith(n)));
    const C = { date: col(['дат', 'date']), cat: col(['раздел', 'категор', 'группа', 'category']), name: col(['назв', 'наимен', 'товар', 'номенклатур', 'name']), size: col(['размер', 'size']),
      color: col(['цвет', 'color']), qty: col(['колич', 'кол-во', 'кол.', 'qty']), sum: col(['сумм', 'выруч', 'amount', 'sum']), pay: col(['оплат', 'payment']) };
    const lack = [['date', 'Дата'], ['name', 'Название'], ['qty', 'Количество'], ['sum', 'Сумма']].filter(([k]) => C[k] < 0).map(x => x[1]);
    if (lack.length) return { error: 'Не нашли столбцы: ' + lack.join(', ') + '. Первая строка должна быть заголовками: Дата, Раздел, Название, Размер, Цвет, Количество, Сумма.' };
    const batch = crypto.createHash('sha256').update(String(text).trim()).digest('hex').slice(0, 12);
    if (P('SELECT 1 FROM meta WHERE key = ?').get('hist:' + batch)) return { error: 'Этот файл уже загружен. Чтобы загрузить заново, сначала отмените прошлую загрузку.' };
    const errors = []; let orders = 0, units = 0, revenue = 0, returns = 0, from = Infinity, to = 0;
    const made = { products: [], variants: [] };
    tx(db, () => {
      const cache = new Map();
      t.lines.forEach((c, i) => {
        const get = k => (C[k] >= 0 ? c[C[k]] || '' : '');
        const row = i + 2, name = clean(get('name'), 80), at = parseDate(get('date')), qty = Math.round(num(get('qty'))), sum = Math.round(num(get('sum')));
        if (!name) { errors.push('Строка ' + row + ': нет названия'); return; }
        if (!at) { errors.push('Строка ' + row + ': непонятная дата «' + get('date') + '» (нужно 24.10.2026 или 2026-10-24, не из будущего)'); return; }
        if (qty < 0 || sum < 0) { returns++; return; } // возвраты в выгрузке 1С идут с минусом: их пропускаем, продажа и так не попала бы в выручку
        if (!(qty >= 1) || !(sum > 0)) { errors.push('Строка ' + row + ': нет количества или суммы'); return; }
        const catName = clean(get('cat'), 40), size = clean(get('size'), 12), color = clean(get('color'), 30), key = [name, catName, size, color].join('|').toLowerCase();
        let hit = cache.get(key);
        if (!hit) {
          let p = catName ? P('SELECT p.* FROM shop_products p JOIN shop_categories c ON c.id = p.category_id WHERE lower(p.name) = lower(?) AND lower(c.name) = lower(?)').get(name, catName)
            : P('SELECT * FROM shop_products WHERE lower(name) = lower(?) ORDER BY active DESC LIMIT 1').get(name);
          if (!p && !createMissing) { errors.push('Строка ' + row + ': «' + name + '» нет в каталоге (включите «Создавать товары, которых нет»)'); return; }
          if (!p) {
            const cn = catName || 'Разное';
            let cat = P('SELECT id FROM shop_categories WHERE lower(name) = lower(?)').get(cn);
            if (!cat) { let id = slug(cn); while (P('SELECT 1 FROM shop_categories WHERE id = ?').get(id)) id += '-1'; P('INSERT INTO shop_categories (id, name, icon, sort) VALUES (?,?,?,?)').run(id, cn, 'tee', P('SELECT COALESCE(MAX(sort),0)+1 s FROM shop_categories').get().s); cat = { id }; }
            const pid = Number(P('INSERT INTO shop_products (category_id, name, price, active, created_at, sort) VALUES (?,?,?,0,?,?)').run(cat.id, name, Math.max(1, Math.round(sum / qty)), Date.now(), 2000 + i).lastInsertRowid);
            made.products.push(pid); p = { id: pid };
          }
          let v = P('SELECT id FROM shop_variants WHERE product_id = ? AND lower(size) = lower(?) AND lower(color) = lower(?)').get(p.id, size, color);
          if (!v) { v = { id: Number(P('INSERT INTO shop_variants (product_id, size, color, stock) VALUES (?,?,?,0)').run(p.id, size, color).lastInsertRowid) }; made.variants.push(v.id); }
          hit = { pid: p.id, vid: v.id }; cache.set(key, hit);
        }
        const token = crypto.randomBytes(9).toString('hex'), day = dayStart(at);
        const number = P('SELECT COUNT(*) n FROM shop_orders WHERE created_at >= ? AND created_at < ?').get(day, day + 86400e3).n + 1;
        const line = [{ variantId: hit.vid, productId: hit.pid, name, size, color, qty, unit: Math.round(sum / qty) }];
        P(`INSERT INTO shop_orders (token, number, channel, status, created_at, name, phone, comment, payment, paid, paid_at, items, total, done_at)
           VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?,?)`).run(token, number, 'store', 'done', at, '', '', 'import:' + batch, payOf(get('pay')), at, JSON.stringify(line), sum, at);
        P('INSERT INTO shop_moves (at, variant_id, delta, reason, ref, note, actor) VALUES (?,?,?,?,?,?,?)').run(at, hit.vid, -qty, 'store', token, 'import:' + batch, 'импорт');
        orders++; units += qty; revenue += sum; from = Math.min(from, at); to = Math.max(to, at);
      });
      if (!orders) throw new Error('Ни одна строка не загружена. ' + (errors[0] || ''));
      P('INSERT INTO meta (key, value) VALUES (?, ?)').run('hist:' + batch, JSON.stringify({ at: Date.now(), by: actor, products: made.products, variants: made.variants }));
    });
    return { ok: true, batch, orders, units, revenue, from, to, returnsSkipped: returns, newProducts: made.products.length, newVariants: made.variants.length, errors: errors.slice(0, 20), errorsTotal: errors.length };
  }
  function historyBatches() {
    return P("SELECT key, value FROM meta WHERE key LIKE 'hist:%' ORDER BY key").all().map(r => {
      const b = r.key.slice(5), info = JSON.parse(r.value), a = P("SELECT COUNT(*) n, COALESCE(SUM(total),0) s, MIN(created_at) f, MAX(created_at) l FROM shop_orders WHERE channel = 'store' AND sold_by_id IS NULL AND comment = ?").get('import:' + b);
      return { batch: b, at: info.at, by: info.by, orders: a.n, revenue: a.s, from: a.f, to: a.l };
    }).sort((x, y) => y.at - x.at);
  }
  function undoHistory(batch) {
    const m = P('SELECT value FROM meta WHERE key = ?').get('hist:' + batch);
    if (!m) return false;
    const info = JSON.parse(m.value);
    tx(db, () => {
      P("DELETE FROM shop_moves WHERE actor = 'импорт' AND reason = 'store' AND note = ?").run('import:' + batch);
      P("DELETE FROM shop_orders WHERE channel = 'store' AND sold_by_id IS NULL AND comment = ?").run('import:' + batch);
      // убираем созданные загрузкой варианты и скрытые товары, если ими больше никто не пользуется
      for (const v of info.variants || []) if (!P('SELECT 1 FROM shop_moves WHERE variant_id = ?').get(v) && !P('SELECT 1 FROM shop_waitlist WHERE variant_id = ?').get(v)) P('DELETE FROM shop_variants WHERE id = ? AND stock = 0').run(v);
      for (const pid of info.products || []) if (!P('SELECT 1 FROM shop_variants WHERE product_id = ?').get(pid)) { P('DELETE FROM shop_photos WHERE product_id = ?').run(pid); P('DELETE FROM shop_products WHERE id = ? AND active = 0').run(pid); }
      P('DELETE FROM meta WHERE key = ?').run('hist:' + batch);
    });
    return true;
  }

  // импорт из 1С / Excel: CSV «Раздел;Название;Размер;Цвет;Цена;Остаток». Остаток ставится инвентаризацией.
  function importCsv(text, actor) {
    const rows = String(text || '').replace(/^﻿/, '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (!rows.length) return { error: 'Таблица пустая: вставьте строки с товарами или выберите файл' };
    if (rows.length > 3001) return { error: 'Слишком большой файл: до 3000 строк за раз' };
    // разделитель: табуляция (скопировано прямо из Excel), «;» (CSV из русского Excel и 1С) или «,»
    const count = ch => rows[0].split(ch).length - 1;
    const sep = ['\t', ';', ','].reduce((a, b) => (count(b) > count(a) ? b : a));
    const split = line => { const out = []; let cur = '', q = false; for (const ch of line) { if (ch === '"') q = !q; else if (ch === sep && !q) { out.push(cur.trim()); cur = ''; } else cur += ch; } out.push(cur.trim()); return out; };
    const head = split(rows[0]).map(h => h.toLowerCase());
    const col = names => head.findIndex(h => names.some(n => h.startsWith(n)));
    const C = { cat: col(['раздел', 'категор', 'группа', 'category']), name: col(['назв', 'наимен', 'товар', 'name']), size: col(['размер', 'size']), color: col(['цвет', 'color']), price: col(['цена', 'price']), stock: col(['остат', 'колич', 'кол-во', 'stock', 'qty']) };
    // без строки заголовков: столбцы по порядку из подсказки
    let start = 1;
    if (C.name < 0 && C.price < 0 && head.length >= 5) { Object.assign(C, { cat: 0, name: 1, size: 2, color: 3, price: 4, stock: 5 }); start = 0; }
    if (C.name < 0 || C.price < 0) return { error: 'Не нашли столбцы «Название» и «Цена». Первая строка должна быть заголовками: Раздел, Название, Размер, Цвет, Цена, Остаток' };
    if (rows.length <= start) return { error: 'Есть только строка заголовков: добавьте под ней строки с товарами' };
    let created = 0, variants = 0, counted = 0; const errors = [];
    tx(db, () => {
      rows.slice(start).forEach((line, i) => {
        const c = split(line), get = k => (C[k] >= 0 ? c[C[k]] || '' : '');
        const name = clean(get('name'), 80), price = int(get('price').replace(/[^\d.,]/g, '').replace(',', '.'), 1, 1e7);
        if (!name || !price) { errors.push(`Строка ${i + start + 1}: нет названия или цены, пропущена`); return; }
        const catName = clean(get('cat'), 40) || 'Разное';
        let cat = P('SELECT id FROM shop_categories WHERE lower(name) = lower(?)').get(catName);
        if (!cat) {
          let id = slug(catName); while (P('SELECT 1 FROM shop_categories WHERE id = ?').get(id)) id += '-1';
          P('INSERT INTO shop_categories (id, name, icon, sort) VALUES (?,?,?,?)').run(id, catName, 'tee', P('SELECT COALESCE(MAX(sort),0)+1 s FROM shop_categories').get().s);
          cat = { id };
        }
        let p = P('SELECT id FROM shop_products WHERE lower(name) = lower(?) AND category_id = ?').get(name, cat.id);
        if (!p) { p = { id: Number(P('INSERT INTO shop_products (category_id, name, price, created_at, sort) VALUES (?,?,?,?,?)').run(cat.id, name, price, Date.now(), 1000 + i).lastInsertRowid) }; created++; }
        else P('UPDATE shop_products SET price = ? WHERE id = ?').run(price, p.id);
        const size = clean(get('size'), 12), color = clean(get('color'), 30);
        let v = P('SELECT * FROM shop_variants WHERE product_id = ? AND size = ? AND color = ?').get(p.id, size, color);
        if (!v) { v = { id: Number(P('INSERT INTO shop_variants (product_id, size, color, stock) VALUES (?,?,?,0)').run(p.id, size, color).lastInsertRowid), stock: 0 }; variants++; }
        // пустой «Остаток» не обнуляет склад
        const rawStock = get('stock').replace(/\s/g, '');
        const stock = rawStock ? int(rawStock, 0, 100000) : null;
        if (stock !== null && stock !== v.stock) { P('UPDATE shop_variants SET stock = ? WHERE id = ?').run(stock, v.id); move(v.id, stock - v.stock, 'count', null, actor, 'импорт'); counted++; }
      });
    });
    return { ok: true, products: created, variants, counted, errors: errors.slice(0, 20) };
  }
  const csvCell = v => { const s = String(v ?? ''); const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s; return /[;"\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe; };
  function stockCsv() {
    const rows = P(`SELECT c.name cat, p.name, v.size, v.color, p.price, v.stock FROM shop_variants v JOIN shop_products p ON p.id = v.product_id
      JOIN shop_categories c ON c.id = p.category_id ORDER BY c.sort, p.sort, p.id, v.id`).all();
    return '﻿' + [['Раздел', 'Название', 'Размер', 'Цвет', 'Цена', 'Остаток', 'Сумма по цене'], ...rows.map(r => [r.cat, r.name, r.size, r.color, r.price, r.stock, r.price * r.stock])]
      .map(r => r.map(csvCell).join(';')).join('\r\n');
  }
  function salesCsv(days) {
    const rows = P('SELECT * FROM shop_orders WHERE created_at >= ? AND status != \'cancelled\' AND status != \'awaiting_payment\' ORDER BY created_at').all(Date.now() - days * 86400e3);
    const d = ts => new Date(ts + 5 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
    return '﻿' + [['Дата', '№', 'Канал', 'Статус', 'Оплата', 'Оплачено', 'Товары', 'Сумма', 'Бонусами', 'Деньгами', 'Скидка'],
      ...rows.map(o => [d(o.created_at), o.number, o.channel === 'store' ? 'зал' : 'онлайн', o.status, o.payment, o.paid ? 'да' : 'нет',
        JSON.parse(o.items).map(i => `${i.qty}x ${i.name} ${[i.color, i.size].filter(Boolean).join('/')}`).join(', '), o.total, o.bonus_used || 0, o.total - (o.bonus_used || 0), o.discount || 0])]
      .map(r => r.map(csvCell).join(';')).join('\r\n');
  }
  function ordersFor(filter) {
    const rows = filter === 'active'
      ? P("SELECT * FROM shop_orders WHERE channel = 'online' AND status IN ('new','packing','ready','awaiting_payment') ORDER BY created_at").all()
      : P('SELECT * FROM shop_orders WHERE created_at >= ? ORDER BY created_at DESC LIMIT 200').all(Date.now() - 30 * 86400e3);
    return rows.map(o => ({ token: o.token, number: o.number, channel: o.channel, status: o.status, createdAt: o.created_at, name: o.name, phone: o.phone,
      comment: o.comment, delivery: o.delivery, address: o.address, payment: o.payment, paid: !!o.paid, items: JSON.parse(o.items), total: o.total, reserveUntil: o.reserve_until || null,
      member: !!o.customer_id, bonusUsed: o.bonus_used || 0, cashback: o.cashback || 0 }));
  }
  function moves(days) {
    return P(`SELECT m.*, v.size, v.color, p.name FROM shop_moves m JOIN shop_variants v ON v.id = m.variant_id JOIN shop_products p ON p.id = v.product_id
      WHERE m.at >= ? AND NOT (m.actor = 'импорт' AND m.reason = 'store' AND m.note LIKE 'import:%') ORDER BY m.at DESC LIMIT 300`).all(Date.now() - days * 86400e3)
      .map(m => ({ at: m.at, name: m.name, size: m.size, color: m.color, delta: m.delta, reason: m.reason, ref: m.ref, note: m.note, actor: m.actor }));
  }
  const PHOTO_TYPES = { 'image/jpeg': [0xff, 0xd8, 0xff], 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/webp': [0x52, 0x49, 0x46, 0x46] };

  function waitlist() {
    return P(`SELECT w.*, v.size, v.color, v.stock, p.name AS product, p.id AS product_id FROM shop_waitlist w
      JOIN shop_variants v ON v.id = w.variant_id JOIN shop_products p ON p.id = v.product_id
      WHERE w.notified_at IS NULL ORDER BY v.stock > 0 DESC, w.created_at`).all()
      .map(r => ({ id: r.id, name: r.name, phone: r.phone, createdAt: r.created_at, product: r.product, productId: r.product_id, size: r.size, color: r.color, stock: r.stock }));
  }
  // аналитика шоурума: продано = оплачено или выдано; брони и неоплаченные доставки — «в работе»
  function stats(days) {
    const now = Date.now(), since = now - days * 86400e3, prevSince = since - days * 86400e3;
    const rows = P("SELECT * FROM shop_orders WHERE created_at >= ? AND status NOT IN ('cancelled','awaiting_payment')").all(prevSince);
    const sold = o => o.paid || o.status === 'done';
    const cur = rows.filter(o => o.created_at >= since), prev = rows.filter(o => o.created_at < since);
    const sum = a => a.reduce((x, o) => x + o.total, 0);
    const curSold = cur.filter(sold), prevSold = prev.filter(sold);
    const delta = (a, b) => (b ? Math.round((a - b) / b * 100) : null);
    const prods = new Map(P('SELECT p.id, p.name, p.price, p.category_id, p.created_at, c.name AS cat FROM shop_products p LEFT JOIN shop_categories c ON c.id = p.category_id').all().map(p => [p.id, p]));
    const top = new Map(), cats = new Map(), sizes = new Map(), channel = { online: { n: 0, sum: 0 }, store: { n: 0, sum: 0 } }, pay = {}, club = { orders: 0, spent: 0, cashback: 0 }, disc = { n: 0, sum: 0 };
    const dayKey = ts => new Date(ts + 5 * 3600e3).toISOString().slice(0, 10);
    const byDay = new Map(Array.from({ length: Math.min(days, 90) }, (_, i) => [dayKey(now - (Math.min(days, 90) - 1 - i) * 86400e3), 0]));
    for (const o of curSold) {
      channel[o.channel === 'store' ? 'store' : 'online'].n++; channel[o.channel === 'store' ? 'store' : 'online'].sum += o.total;
      // способы оплаты считаем деньгами; часть, оплаченная бонусами клуба, идёт отдельной строкой
      const pk = o.payment === 'online' ? 'kaspi_online' : o.payment; pay[pk] = pay[pk] || { n: 0, sum: 0 }; pay[pk].n++; pay[pk].sum += o.total - (o.bonus_used || 0);
      if (o.bonus_used > 0) { pay.bonus = pay.bonus || { n: 0, sum: 0 }; pay.bonus.n++; pay.bonus.sum += o.bonus_used; }
      if (o.discount > 0) { disc.n++; disc.sum += o.discount; }
      club.orders += o.customer_id ? 1 : 0; club.spent += o.bonus_used || 0; club.cashback += o.cashback_done ? o.cashback : 0;
      if (byDay.has(dayKey(o.created_at))) byDay.set(dayKey(o.created_at), byDay.get(dayKey(o.created_at)) + o.total);
      for (const i of JSON.parse(o.items)) {
        const t = top.get(i.productId) || { id: i.productId, name: prods.get(i.productId)?.name || i.name, qty: 0, revenue: 0 };
        t.qty += i.qty; t.revenue += i.unit * i.qty; top.set(i.productId, t);
        const c = prods.get(i.productId)?.cat || '—'; const cc = cats.get(c) || { name: c, qty: 0, revenue: 0 }; cc.qty += i.qty; cc.revenue += i.unit * i.qty; cats.set(c, cc);
        if (i.size) sizes.set(i.size, (sizes.get(i.size) || 0) + i.qty);
      }
    }
    const revenue = sum(curSold), units = curSold.reduce((x, o) => x + JSON.parse(o.items).reduce((a, i) => a + i.qty, 0), 0);
    // лежит без движения: есть на складе, а продаж за 30 дней нет (и вещь в каталоге дольше 30 дней)
    const lastSale = new Map(P("SELECT v.product_id, MAX(m.at) at FROM shop_moves m JOIN shop_variants v ON v.id = m.variant_id WHERE m.reason IN ('online','store') GROUP BY v.product_id").all().map(r => [r.product_id, r.at]));
    const stockBy = P('SELECT product_id, SUM(stock) units FROM shop_variants GROUP BY product_id').all();
    const dead = stockBy.filter(r => r.units > 0).map(r => {
      const p = prods.get(r.product_id); if (!p) return null;
      const last = lastSale.get(r.product_id) || null, ref = last || p.created_at;
      return { id: p.id, name: p.name, units: r.units, value: r.units * p.price, lastSale: last, days: Math.floor((now - ref) / 86400e3) };
    }).filter(x => x && x.days >= 30).sort((a, b) => b.value - a.value).slice(0, 10);
    // заканчивается то, что продаётся: остаток 0–1 и были продажи за 30 дней
    const sold30 = new Map(P("SELECT variant_id, -SUM(delta) n FROM shop_moves WHERE reason IN ('online','store','cancel') AND at >= ? GROUP BY variant_id").all(now - 30 * 86400e3).map(r => [r.variant_id, r.n]));
    const low = P('SELECT v.id, v.size, v.color, v.stock, p.name FROM shop_variants v JOIN shop_products p ON p.id = v.product_id WHERE p.active = 1 AND v.stock <= 1').all()
      .filter(v => sold30.get(v.id) > 0).map(v => ({ name: v.name, size: v.size, color: v.color, stock: v.stock, sold30: sold30.get(v.id) })).sort((a, b) => b.sold30 - a.sold30).slice(0, 10);
    const waiting = P('SELECT p.name, v.size, v.color, COUNT(*) n FROM shop_waitlist w JOIN shop_variants v ON v.id = w.variant_id JOIN shop_products p ON p.id = v.product_id WHERE w.notified_at IS NULL GROUP BY w.variant_id ORDER BY n DESC LIMIT 10').all();
    const pending = cur.filter(o => !sold(o));
    return {
      days, revenue, orders: curSold.length, avg: curSold.length ? Math.round(revenue / curSold.length) : 0, units,
      delta: { revenue: delta(revenue, sum(prevSold)), orders: delta(curSold.length, prevSold.length) },
      pending: { n: pending.length, sum: sum(pending), reserves: pending.filter(o => o.payment === 'reserve').length },
      channel, pay, club, discounts: disc, byDay: [...byDay].map(([day, v]) => ({ day, revenue: v })),
      top: [...top.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 10),
      categories: [...cats.values()].sort((a, b) => b.revenue - a.revenue),
      sizes: [...sizes].map(([size, qty]) => ({ size, qty })).sort((a, b) => b.qty - a.qty),
      dead, low, waiting
    };
  }

  async function admin(req, res, p, send, url) {
    if (!p.startsWith('/api/admin/shop/')) return false;
    const actor = 'owner';
    const ok = (code, body) => (send(code, body), true);
    if (req.method === 'GET' && p === '/api/admin/shop/products') return ok(200, adminProducts());
    if (req.method === 'GET' && p === '/api/admin/shop/stats') return ok(200, stats(Math.min(365, Math.max(1, +url.searchParams.get('days') || 30))));
    if (req.method === 'GET' && p === '/api/admin/shop/waitlist') return ok(200, waitlist());
    const wd = p.match(/^\/api\/admin\/shop\/waitlist\/(\d{1,9})$/);
    if (req.method === 'POST' && wd) { P('UPDATE shop_waitlist SET notified_at = ? WHERE id = ?').run(Date.now(), +wd[1]); return ok(200, { ok: true }); }
    if (req.method === 'POST' && p === '/api/admin/shop/categories') {
      const b = await readBody(req);
      const name = clean(b.name, 40);
      if (name.length < 2) return ok(400, { error: 'Введите название раздела' });
      if (P('SELECT 1 FROM shop_categories WHERE lower(name) = lower(?)').get(name)) return ok(400, { error: 'Такой раздел уже есть' });
      let id = slug(b.id || name); while (P('SELECT 1 FROM shop_categories WHERE id = ?').get(id)) id += '-1';
      const icon = ['tee', 'longsleeve', 'hoodie', 'pants', 'jacket', 'coat', 'blazer', 'dress', 'bag', 'cap'].includes(b.icon) ? b.icon : 'tee';
      P('INSERT INTO shop_categories (id, name, name_kk, name_en, icon, sort) VALUES (?,?,?,?,?,?)').run(id, name, clean(b.name_kk, 40), clean(b.name_en, 40), icon, P('SELECT COALESCE(MAX(sort),0)+1 s FROM shop_categories').get().s);
      return ok(201, { id });
    }
    if (req.method === 'POST' && p === '/api/admin/shop/products') {
      const b = await readBody(req, 30000);
      const { f, error } = productFields(b, false);
      if (error) return ok(400, { error });
      let id;
      try {
        tx(db, () => {
          id = Number(P(`INSERT INTO shop_products (category_id, name, name_kk, name_en, description, description_kk, description_en, price, old_price, sort, created_at, origin, is_new)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(f.category_id, f.name, f.name_kk, f.name_en, f.description, f.description_kk, f.description_en, f.price, f.old_price ?? null, P('SELECT COALESCE(MAX(sort),0)+1 s FROM shop_products').get().s, Date.now(), f.origin || '', f.is_new ?? 1).lastInsertRowid);
          for (const v of Array.isArray(b.variants) ? b.variants.slice(0, 60) : []) { const r = addVariant(id, v); if (r.error) throw new Error(r.error); }
        });
      } catch (e) { return ok(400, { error: e.message }); }
      return ok(201, { id });
    }
    const pm = p.match(/^\/api\/admin\/shop\/products\/(\d{1,9})(\/variants|\/photos)?$/);
    if (pm) {
      const pid = +pm[1];
      if (!P('SELECT 1 FROM shop_products WHERE id = ?').get(pid)) return ok(404, { error: 'Товар не найден' });
      if (req.method === 'PATCH' && !pm[2]) {
        const { f, error } = productFields(await readBody(req, 30000), true);
        if (error) return ok(400, { error });
        const keys = Object.keys(f);
        if (keys.length) P(`UPDATE shop_products SET ${keys.map(k => k + ' = ?').join(', ')} WHERE id = ?`).run(...keys.map(k => f[k]), pid);
        return ok(200, { ok: true });
      }
      if (req.method === 'POST' && pm[2] === '/variants') {
        const r = addVariant(pid, await readBody(req));
        return ok(r.error ? 400 : 201, r);
      }
      if (req.method === 'POST' && pm[2] === '/photos') {
        const b = await readBody(req, 2_200_000);
        const sig = PHOTO_TYPES[b.mime];
        const buf = sig && typeof b.data === 'string' ? Buffer.from(b.data, 'base64') : null;
        if (!buf || buf.length < 100 || !sig.every((x, i) => buf[i] === x)) return ok(400, { error: 'Нужна картинка JPEG, PNG или WebP' });
        if (buf.length > 1_500_000) return ok(400, { error: 'Фото больше 1,5 МБ' });
        if (P('SELECT COUNT(*) n FROM shop_photos WHERE product_id = ?').get(pid).n >= 8) return ok(400, { error: 'Не больше 8 фото у товара' });
        const id = Number(P('INSERT INTO shop_photos (product_id, mime, data, sort, created_at) VALUES (?,?,?,?,?)').run(pid, b.mime, buf, P('SELECT COALESCE(MAX(sort),0)+1 s FROM shop_photos WHERE product_id = ?').get(pid).s, Date.now()).lastInsertRowid);
        return ok(201, { id });
      }
    }
    const phm = p.match(/^\/api\/admin\/shop\/photos\/(\d{1,9})$/);
    if (req.method === 'DELETE' && phm) { P('DELETE FROM shop_photos WHERE id = ?').run(+phm[1]); return ok(200, { ok: true }); }
    // главное фото: первым в списке
    const phf = p.match(/^\/api\/admin\/shop\/photos\/(\d{1,9})\/first$/);
    if (req.method === 'POST' && phf) { P('UPDATE shop_photos SET sort = (SELECT COALESCE(MIN(sort),0)-1 FROM shop_photos s2 WHERE s2.product_id = shop_photos.product_id) WHERE id = ?').run(+phf[1]); return ok(200, { ok: true }); }
    if (req.method === 'POST' && p === '/api/admin/shop/stock') { const r = adjust(await readBody(req), actor); return ok(r.error ? 400 : 200, r); }
    if (req.method === 'GET' && p === '/api/admin/shop/moves') return ok(200, moves(Math.min(365, Math.max(1, +url.searchParams.get('days') || 30))));
    if (req.method === 'POST' && p === '/api/admin/shop/club/verify') {
      if (limits.hit('shop-club:' + actor, 60e3, 60)) return ok(429, { error: 'Слишком много запросов' });
      const r = CLUB ? CLUB.verify(CLUB.lookup((await readBody(req)).code), actor, req) : { status: 404, body: { error: 'Участник клуба не найден' } };
      return ok(r.status, r.status === 200 ? { ...r.body, cashbackPercent: CLUB.cashbackPercent, maxBonusPercent: CLUB.maxBonusPercent, loyal: loyalInfo(r.body.id), loyalty: loyalty() } : r.body);
    }
    if (req.method === 'POST' && p === '/api/admin/shop/club') {
      // найти участника клуба для чека в зале: по QR можно списать бонусы, по номеру только начислить
      if (limits.hit('shop-club:' + actor, 60e3, 60)) return ok(429, { error: 'Слишком много запросов' });
      const f = CLUB && CLUB.lookup((await readBody(req)).code);
      return ok(f ? 200 : 404, f ? { ...CLUB.view(f.c, f.byQr), cashbackPercent: CLUB.cashbackPercent, maxBonusPercent: CLUB.maxBonusPercent, loyal: loyalInfo(f.c.id), loyalty: loyalty() } : { error: 'Участник клуба не найден' });
    }
    if (req.method === 'GET' && p === '/api/admin/shop/loyalty') return ok(200, loyalty());
    if (req.method === 'PUT' && p === '/api/admin/shop/loyalty') {
      const b = await readBody(req), num0 = v => Math.round(Number(v));
      const tiers = (Array.isArray(b.tiers) ? b.tiers : []).slice(0, 5).map(t => ({ from: num0(t.from), pct: num0(t.pct) })).filter(t => t.from > 0 && t.pct > 0);
      const check = { from: num0(b.check && b.check.from), pct: num0(b.check && b.check.pct) };
      if (tiers.some(t => !(t.pct <= 50 && t.from <= 1e9)) || !(check.pct >= 0 && check.pct <= 50 && check.from >= 0 && check.from <= 1e9)) return ok(400, { error: 'Скидка от 0 до 50%, суммы положительные' });
      tiers.sort((a, b2) => a.from - b2.from);
      if (tiers.some((t, i) => i && t.pct <= tiers[i - 1].pct)) return ok(400, { error: 'Чем больше сумма покупок, тем больше должна быть скидка' });
      P("INSERT OR REPLACE INTO meta (key, value) VALUES ('shop_loyalty', ?)").run(JSON.stringify({ tiers, check }));
      audit(actor, 'shop.loyalty', JSON.stringify({ tiers, check }), req);
      return ok(200, loyalty());
    }
    if (req.method === 'GET' && p === '/api/admin/shop/sales/recent') return ok(200, storeSales(Math.min(90, Math.max(1, +url.searchParams.get('days') || 30))));
    const rt = p.match(/^\/api\/admin\/shop\/sales\/([a-f0-9]{8,40})\/return$/);
    if (req.method === 'POST' && rt) { const r = returnSale(rt[1], actor, 'owner', (await readBody(req)).reason, req); return ok(r.status, r.body || { error: r.error }); }
    if (req.method === 'POST' && p === '/api/admin/shop/import/history') {
      if (limits.hit('shop-hist:' + clientIp(req), 3600e3, 10)) return ok(429, { error: 'Слишком много загрузок, попробуйте позже' });
      const b = await readBody(req, 6_000_000);
      const r = importHistory(b.csv, actor, b.create !== false);
      if (!r.error) audit(actor, 'shop.history.import', `${r.orders} продаж на ${r.revenue} ₸ (${r.batch})`, req);
      return ok(r.error ? 400 : 200, r);
    }
    if (req.method === 'GET' && p === '/api/admin/shop/import/history') return ok(200, historyBatches());
    const hu = p.match(/^\/api\/admin\/shop\/import\/history\/([a-f0-9]{12})$/);
    if (req.method === 'DELETE' && hu) { if (!undoHistory(hu[1])) return ok(404, { error: 'Загрузка не найдена' }); audit(actor, 'shop.history.undo', hu[1], req); return ok(200, { ok: true }); }
    if (req.method === 'POST' && p === '/api/admin/shop/sale') { const r = storeSale(await readBody(req, 40000), actor); return ok(r.error ? 400 : 201, r); }
    if (req.method === 'GET' && p === '/api/admin/shop/orders') return ok(200, ordersFor(url.searchParams.get('filter') === 'active' ? 'active' : 'recent'));
    const om = p.match(/^\/api\/admin\/shop\/orders\/([a-f0-9]{8,40})$/);
    if (req.method === 'PATCH' && om) {
      const b = await readBody(req);
      if (!STATUSES.includes(b.status)) return ok(400, { error: 'Неизвестный статус' });
      const st = setStatus(om[1], b.status);
      if (!st) return ok(404, { error: E(req, 'noOrder') });
      if (st === 'final') return ok(409, { error: 'Заказ отменён: изменить его нельзя. Оформите новую продажу' });
      // оплата при получении: выдали — значит, деньги получены
      if (b.status === 'done') P("UPDATE shop_orders SET paid = 1, paid_at = COALESCE(paid_at, ?) WHERE token = ? AND payment IN ('cash','reserve')").run(Date.now(), om[1]);
      return ok(200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/admin/shop/import') { const b = await readBody(req, 1_000_000); const r = importCsv(b.csv, actor); return ok(r.error ? 400 : 200, r); }
    const file = (name, body) => { res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(body); return true; };
    if (req.method === 'GET' && p === '/api/admin/shop/stock.csv') return file('alpha-showroom-stock.csv', stockCsv());
    if (req.method === 'GET' && p === '/api/admin/shop/sales.csv') return file('alpha-showroom-sales.csv', salesCsv(Math.min(365, Math.max(1, +url.searchParams.get('days') || 30))));
    return false;
  }

  // ================= экран продавца: заказы с сайта и продажа в зале, без денег за период и настроек =================
  async function seller(req, res, p, send, me) {
    if (!p.startsWith('/api/staff/shop/')) return false;
    const ok = (code, body) => (send(code, body), true);
    if (me.role !== 'seller' && me.role !== 'manager') return ok(403, { error: E(req, 'forbidden') });
    // каталог с остатками: чтобы собрать заказ и пробить продажу (без продаж за 30 дней)
    if (req.method === 'GET' && p === '/api/staff/shop/products') {
      const d = adminProducts();
      return ok(200, { categories: d.categories, products: d.products.filter(x => x.active).map(x => ({ ...x, variants: x.variants.map(({ sold30, ...v }) => v) })) });
    }
    if (req.method === 'GET' && p === '/api/staff/shop/orders') return ok(200, ordersFor('active'));
    if (req.method === 'GET' && p === '/api/staff/shop/waitlist') return ok(200, waitlist());
    const wd = p.match(/^\/api\/staff\/shop\/waitlist\/(\d{1,9})$/);
    if (req.method === 'POST' && wd) { P('UPDATE shop_waitlist SET notified_at = ? WHERE id = ?').run(Date.now(), +wd[1]); return ok(200, { ok: true }); }
    const om = p.match(/^\/api\/staff\/shop\/orders\/([a-f0-9]{8,40})$/);
    if (req.method === 'PATCH' && om) {
      const b = await readBody(req);
      if (!STATUSES.includes(b.status)) return ok(400, { error: 'Неизвестный статус' });
      const st = setStatus(om[1], b.status);
      if (!st) return ok(404, { error: E(req, 'noOrder') });
      if (st === 'final') return ok(409, { error: 'Заказ отменён: изменить его нельзя. Оформите новую продажу' });
      if (b.status === 'done') P("UPDATE shop_orders SET paid = 1, paid_at = COALESCE(paid_at, ?) WHERE token = ? AND payment IN ('cash','reserve')").run(Date.now(), om[1]);
      return ok(200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/staff/shop/club/verify') {
      if (limits.hit('shop-club:' + me.name, 60e3, 60)) return ok(429, { error: 'Слишком много запросов' });
      const r = CLUB ? CLUB.verify(CLUB.lookup((await readBody(req)).code), me.name, req) : { status: 404, body: { error: 'Участник клуба не найден' } };
      return ok(r.status, r.status === 200 ? { ...r.body, cashbackPercent: CLUB.cashbackPercent, maxBonusPercent: CLUB.maxBonusPercent, loyal: loyalInfo(r.body.id), loyalty: loyalty() } : r.body);
    }
    if (req.method === 'POST' && p === '/api/staff/shop/club') {
      // найти участника клуба для чека в зале: по QR можно списать бонусы, по номеру только начислить
      if (limits.hit('shop-club:' + me.name, 60e3, 60)) return ok(429, { error: 'Слишком много запросов' });
      const f = CLUB && CLUB.lookup((await readBody(req)).code);
      return ok(f ? 200 : 404, f ? { ...CLUB.view(f.c, f.byQr), cashbackPercent: CLUB.cashbackPercent, maxBonusPercent: CLUB.maxBonusPercent, loyal: loyalInfo(f.c.id), loyalty: loyalty() } : { error: 'Участник клуба не найден' });
    }
    if (req.method === 'GET' && p === '/api/staff/shop/sales/recent') return ok(200, storeSales(me.role === 'seller' ? 2 : 30, me.role === 'seller' ? me.id : null));
    const srt = p.match(/^\/api\/staff\/shop\/sales\/([a-f0-9]{8,40})\/return$/);
    if (req.method === 'POST' && srt) {
      if (limits.hit('shop-return:' + me.id, 3600e3, 20)) return ok(429, { error: 'Слишком много возвратов за час. Позовите руководителя.' });
      const r = returnSale(srt[1], me.name, me.role === 'seller' ? 'seller' : 'owner', (await readBody(req)).reason, req, me.id); return ok(r.status, r.body || { error: r.error });
    }
    if (req.method === 'POST' && p === '/api/staff/shop/sale') { const r = storeSale(await readBody(req, 40000), me.name, me.id); return ok(r.error ? 400 : 201, r); }
    return ok(404, { error: 'Не найдено' });
  }

  const hasOrder = token => !!P('SELECT 1 FROM shop_orders WHERE token = ?').get(token);
  const isOnlineOrder = token => !!P("SELECT 1 FROM shop_orders WHERE token = ? AND payment = 'online'").get(token);
  // сумма к оплате онлайн-заказа шоурума: сверяем с уведомлением платёжного провайдера
  const payable = token => { const o = P("SELECT total, bonus_used, external_id FROM shop_orders WHERE token = ? AND payment = 'online'").get(token); return o ? { amount: o.total - (o.bonus_used || 0), externalId: o.external_id } : null; };
  const setClub = c => { CLUB = c; };
  return { handle, admin, seller, maintenance, markPaid, setStatus, hasOrder, isOnlineOrder, payable, setClub, catalog, product, move };
}

module.exports = { createShop };
