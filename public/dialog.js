// Подтверждения и сообщения в стиле ALPHA вместо системных confirm()/alert():
// окно по центру поверх всего, затемнение фона, крупные кнопки. Случайно не нажать: фокус на «Нет», Enter не подтверждает опасное.
//   if (!(await ask(text, { ok: 'Отменить заказ', danger: true }))) return;
//   await say(text);
(function () {
  const css = `
.dlg-back{position:fixed;inset:0;z-index:1000;background:rgba(26,10,13,.55);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);display:grid;place-items:center;padding:20px;opacity:0;transition:opacity .18s}
.dlg-back.on{opacity:1}
.dlg{background:var(--paper,#fffbf7);color:var(--espresso,#1f0d10);border-radius:24px;padding:28px 24px 22px;width:min(400px,100%);text-align:center;box-shadow:0 30px 80px rgba(26,10,13,.35);transform:translateY(12px) scale(.97);transition:transform .2s cubic-bezier(.2,1.2,.4,1);font-family:var(--sans,'Montserrat',system-ui,sans-serif)}
.dlg-back.on .dlg{transform:none}
.dlg-ic{width:56px;height:56px;border-radius:50%;margin:0 auto 14px;display:grid;place-items:center;background:#f8e9e7;color:var(--caramel,#8e1f2f)}
.dlg-ic.warn{background:#f2dde0;color:#9e1f33}
.dlg-ic svg{width:28px;height:28px}
.dlg-t{font-family:var(--serif,'Cormorant Garamond',Georgia,serif);font-size:1.45rem;font-weight:700;line-height:1.25;margin-bottom:6px}
.dlg-s{font-size:.9rem;color:var(--muted,#8b7471);line-height:1.45}
.dlg-b{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:22px}
.dlg-b.one{grid-template-columns:1fr}
.dlg-b button{font:inherit;font-weight:800;font-size:.95rem;min-height:48px;border-radius:999px;cursor:pointer;border:1.5px solid var(--line,#e6d6cc);background:var(--cream,#f5eee6);color:var(--espresso,#1f0d10)}
.dlg-b button.yes{background:var(--espresso,#1f0d10);border-color:var(--espresso,#1f0d10);color:var(--cream,#f5eee6)}
.dlg-b button.yes.danger{background:#9e1f33;border-color:#9e1f33;color:#fff}
.dlg-b button:focus-visible{outline:3px solid var(--caramel-2,#d6a5ac);outline-offset:2px}`;
  const st = document.createElement('style'); st.textContent = css;
  (document.head || document.documentElement).appendChild(st);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const T = k => (window.tp ? window.tp(k) : k);
  const icon = name => (window.ic ? window.ic(name) : '');

  function open(text, o) {
    return new Promise(resolve => {
      const back = document.createElement('div');
      back.className = 'dlg-back';
      back.setAttribute('role', o.alert ? 'alertdialog' : 'dialog');
      back.setAttribute('aria-modal', 'true');
      // первая строка — заголовок, остальное — пояснение
      const [title, ...rest] = String(text).split(/(?<=[?!.])\s+(?=\S)/);
      back.innerHTML = `<div class="dlg">
        <div class="dlg-ic ${o.danger ? 'warn' : ''}">${icon(o.danger ? 'x' : o.alert ? 'bell' : 'check')}</div>
        <div class="dlg-t">${esc(title)}</div>${rest.length ? `<div class="dlg-s">${esc(rest.join(' '))}</div>` : ''}
        <div class="dlg-b ${o.alert ? 'one' : ''}">
          ${o.alert ? '' : `<button type="button" class="no">${esc(o.cancel || T('dlg.no'))}</button>`}
          <button type="button" class="yes ${o.danger ? 'danger' : ''}">${esc(o.ok || T(o.alert ? 'dlg.ok' : 'dlg.yes'))}</button>
        </div></div>`;
      const prev = document.activeElement;
      const done = v => {
        back.classList.remove('on'); document.removeEventListener('keydown', key, true);
        setTimeout(() => back.remove(), 180);
        if (prev && prev.focus) try { prev.focus(); } catch { /* ignore */ }
        resolve(v);
      };
      const key = e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(!!o.alert); }
        if (e.key === 'Tab') { // фокус не уходит из окна
          const bs = [...back.querySelectorAll('button')]; const i = bs.indexOf(document.activeElement);
          e.preventDefault(); bs[(i + (e.shiftKey ? -1 : 1) + bs.length) % bs.length].focus();
        }
      };
      back.querySelector('.yes').onclick = () => done(true);
      const no = back.querySelector('.no'); if (no) no.onclick = () => done(false);
      back.onclick = e => { if (e.target === back) done(!!o.alert); };
      document.addEventListener('keydown', key, true);
      document.body.appendChild(back);
      requestAnimationFrame(() => back.classList.add('on'));
      // для опасных действий фокус на «Нет»: Enter не подтвердит случайно
      (no && o.danger ? no : back.querySelector('.yes')).focus();
    });
  }
  window.ask = (text, o = {}) => open(text, o);
  window.say = (text, o = {}) => open(text, { ...o, alert: true });
})();
