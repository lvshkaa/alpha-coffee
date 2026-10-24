// QR без сторонних библиотек: уровень коррекции M (~15%), байтовый режим, маска 0.
// Версия 3 (29×29, до 42 байт) для карты клуба, версия 4 (33×33, до 62 байт) для ссылки Google Authenticator.
// window.qrMatrix(text) → массив строк из 0/1; window.qrSvg(text, color) → SVG с отступом 4 модуля.
(function () {
  // версия: размер, блоки данных (кодовых слов в блоке), коррекция на блок, центр выравнивающего узора
  const VERSIONS = [
    { v: 3, size: 29, blocks: [44], ecc: 26, align: 22, cap: 42 },
    { v: 4, size: 33, blocks: [32, 32], ecc: 18, align: 26, cap: 62 }
  ];
  const pick = n => { const V = VERSIONS.find(x => n <= x.cap); if (!V) throw new Error('QR: слишком длинный текст'); return V; };

  // поле GF(256) с образующим многочленом 0x11d и коды Рида — Соломона
  const EXP = new Array(512), LOG = new Array(256);
  for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
  function rsGenerator(n) {
    let g = [1];
    for (let i = 0; i < n; i++) {
      const next = new Array(g.length + 1).fill(0);
      for (let j = 0; j < g.length; j++) { next[j] ^= g[j]; next[j + 1] ^= mul(g[j], EXP[i]); }
      g = next;
    }
    return g;
  }
  function rsEncode(data, n) {
    const g = rsGenerator(n), res = new Array(n).fill(0);
    for (const d of data) {
      const f = d ^ res.shift(); res.push(0);
      if (f) for (let i = 0; i < n; i++) res[i] ^= mul(g[i + 1], f);
    }
    return res;
  }

  function codewords(text) {
    const bytes = [...new TextEncoder().encode(text)];
    const V = pick(bytes.length), DATA_CW = V.blocks.reduce((a, b) => a + b, 0);
    const bits = [];
    const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
    put(0b0100, 4); put(bytes.length, 8); bytes.forEach(b => put(b, 8));
    put(0, Math.min(4, DATA_CW * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    for (let pad = 0; data.length < DATA_CW; pad ^= 1) data.push(pad ? 0x11 : 0xec);
    // делим на блоки, у каждого своя коррекция; в QR кладём их вперемешку: 1-й байт каждого блока, 2-й…
    const blocks = []; let at = 0;
    for (const n of V.blocks) { blocks.push(data.slice(at, at + n)); at += n; }
    const eccs = blocks.map(b => rsEncode(b, V.ecc));
    const out = [];
    for (let i = 0; i < Math.max(...V.blocks); i++) blocks.forEach(b => { if (i < b.length) out.push(b[i]); });
    for (let i = 0; i < V.ecc; i++) eccs.forEach(e => out.push(e[i]));
    return out;
  }

  function qrMatrix(text) {
    const V = pick(new TextEncoder().encode(text).length), SIZE = V.size;
    const m = Array.from({ length: SIZE }, () => new Array(SIZE).fill(null)); // null = место для данных
    const set = (r, c, v) => { m[r][c] = v ? 1 : 0; };
    // поисковые узоры с белой рамкой
    for (const [r0, c0] of [[0, 0], [0, SIZE - 7], [SIZE - 7, 0]]) {
      for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
        const rr = r0 + r, cc = c0 + c;
        if (rr < 0 || cc < 0 || rr >= SIZE || cc >= SIZE) continue;
        const on = r >= 0 && r <= 6 && c >= 0 && c <= 6 && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        set(rr, cc, on);
      }
    }
    // синхронизирующие линии
    for (let i = 8; i < SIZE - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    // выравнивающий узор: версия 3 — центр (22, 22), версия 4 — (26, 26)
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(V.align + r, V.align + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
    // тёмный модуль и место под формат (заполним ниже)
    set(4 * V.v + 9, 8, 1);
    for (let i = 0; i < 9; i++) { if (m[8][i] === null) m[8][i] = 0; if (m[i][8] === null) m[i][8] = 0; }
    for (let i = 0; i < 8; i++) { if (m[8][SIZE - 1 - i] === null) m[8][SIZE - 1 - i] = 0; if (m[SIZE - 1 - i][8] === null) m[SIZE - 1 - i][8] = 0; }
    const reserved = m.map(row => row.map(v => v !== null));

    // данные: змейкой по парам столбцов снизу справа, столбец 6 пропускаем; маска 0: (r + c) % 2 == 0
    const bits = [];
    codewords(text).forEach(cw => { for (let i = 7; i >= 0; i--) bits.push((cw >> i) & 1); });
    let k = 0, up = true;
    for (let col = SIZE - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let i = 0; i < SIZE; i++) {
        const r = up ? SIZE - 1 - i : i;
        for (const c of [col, col - 1]) {
          if (reserved[r][c]) continue;
          const bit = k < bits.length ? bits[k++] : 0;
          m[r][c] = bit ^ ((r + c) % 2 === 0 ? 1 : 0);
        }
      }
      up = !up;
    }

    // строка формата: уровень M (00) + маска 000, BCH(15,5) и XOR 0x5412 → 101010000010010
    const fmt = '101010000010010'.split('').map(Number);
    for (let i = 0; i < 15; i++) {
      const b = fmt[i];
      // копия 1 вокруг левого верхнего узора
      if (i < 6) m[8][i] = b; else if (i === 6) m[8][7] = b; else if (i === 7) m[8][8] = b; else if (i === 8) m[7][8] = b; else m[14 - i][8] = b;
      // копия 2: снизу слева и сверху справа
      if (i < 7) m[SIZE - 1 - i][8] = b; else m[8][SIZE - 15 + i] = b;
    }
    return m;
  }

  function qrSvg(text, color) {
    const m = qrMatrix(text), q = 4, n = m.length + q * 2;
    let d = '';
    m.forEach((row, r) => row.forEach((v, c) => { if (v) d += `M${c + q} ${r + q}h1v1h-1z`; }));
    return `<svg class="qr" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges" role="img" aria-label="QR"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="${color || '#000'}"/></svg>`;
  }

  if (typeof window !== 'undefined') { window.qrMatrix = qrMatrix; window.qrSvg = qrSvg; }
  if (typeof module !== 'undefined') module.exports = { qrMatrix, qrSvg, codewords, rsEncode };
})();
