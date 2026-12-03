/** Small DOM helpers. All user-supplied text MUST go through esc(). */
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const fmt = (n) => Number(n || 0).toLocaleString('en-US');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function toast(msg, type = 'info', ms = 3500) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  document.getElementById('toast-root').append(el);
  setTimeout(() => el.remove(), ms);
}

/** Open a modal. `html` is trusted markup; returns {el, close}. */
export function modal(html, { onClose, dismissible = true } = {}) {
  const root = document.getElementById('modal-root');
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `<div class="modal panel" role="dialog" aria-modal="true">
    ${dismissible ? '<button class="icon-btn close" data-close aria-label="Close">✕</button>' : ''}${html}</div>`;
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); onClose?.(); };
  const onKey = (e) => { if (e.key === 'Escape' && dismissible) close(); };
  wrap.addEventListener('click', (e) => {
    if ((e.target === wrap && dismissible) || e.target.closest('[data-close]')) close();
  });
  document.addEventListener('keydown', onKey);
  root.append(wrap);
  wrap.querySelector('input,button:not(.close)')?.focus();
  return { el: wrap.querySelector('.modal'), close };
}

export function confirmModal({ title, body, ok = 'Confirm', cancel = 'Cancel' }) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal(`<h2>${esc(title)}</h2><p class="muted">${esc(body)}</p>
      <div class="modal-actions"><button class="btn" data-no>${esc(cancel)}</button><button class="btn btn-red" data-yes>${esc(ok)}</button></div>`,
    { onClose: () => { if (!done) resolve(false); } });
    m.el.querySelector('[data-yes]').onclick = () => { done = true; m.close(); resolve(true); };
    m.el.querySelector('[data-no]').onclick = () => { done = true; m.close(); resolve(false); };
  });
}

export function countdown(ms) {
  if (ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return `${d}D ${p(h)}H ${p(m)}M ${p(ss)}S`;
}

/** Same rules as the server (shown live while typing). */
export function passwordChecks(pw, username = '') {
  return [
    { ok: pw.length >= 8, label: '8+ characters' },
    { ok: /[A-Z]/.test(pw), label: 'Uppercase letter' },
    { ok: /[a-z]/.test(pw), label: 'Lowercase letter' },
    { ok: /[0-9]/.test(pw), label: 'Number' },
    { ok: /[^A-Za-z0-9]/.test(pw), label: 'Symbol' },
    { ok: !username || !pw.toLowerCase().includes(username.toLowerCase()), label: 'Not your username' },
  ];
}

export const NETWORKS = { MTN: ['76', '77', '78', '79'], Airtel: ['70', '74', '75'] };
export function detectNetwork(input) {
  let d = String(input).replace(/[\s\-()]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('256')) d = d.slice(3);
  else if (d.startsWith('0')) d = d.slice(1);
  const valid = /^7\d{8}$/.test(d);
  const net = Object.keys(NETWORKS).find((n) => NETWORKS[n].includes(d.slice(0, 2)));
  return { network: net || null, valid: valid && !!net, digits: d };
}

/** Player photo (served by the server, cache-busted by version) or their initial. */
export const avatarUrl = (id, v) => `/api/avatar/${Number(id)}?v=${Number(v) || 0}`;
export function avatarHtml({ id, av, name }) {
  if (av > 0 && id) return `<img class="av-img" src="${avatarUrl(id, av)}" alt="" loading="lazy" draggable="false">`;
  return esc((name || '?').trim()[0]?.toUpperCase() || '?');
}
