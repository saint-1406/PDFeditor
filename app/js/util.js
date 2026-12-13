// Общие мелочи: DOM, иконки, уведомления, диалоги, матрицы.

export const $ = s => document.querySelector(s);
export const $$ = s => [...document.querySelectorAll(s)];
export function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}
export const dpr = () => Math.min(window.devicePixelRatio || 1, 3);
export const measureCtx = document.createElement('canvas').getContext('2d');
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/* ---------- иконки (24×24, обводка) ---------- */
const P = {
  open: '<path d="M3 7.5V18a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-7l-2-2.5H5A2 2 0 0 0 3 7.5Z"/>',
  save: '<path d="M5 3h11l4 4v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 1-2Z"/><path d="M8 3v5h7V3"/><rect x="7" y="13" width="10" height="6" rx="1"/>',
  share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.6-4.6M8.2 13.2l7.6 4.6"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.2a2.6 2.6 0 0 1 5 .9c0 1.8-2.5 2.3-2.5 4"/><path d="M12 17.5h.01"/>',
  cursor: '<path d="m4 3 6.5 17 2.3-7.2L20 10.5Z"/><path d="m13 13 6 6"/>',
  type: '<path d="M4 7V5h16v2M9 19h6M12 5v14"/>',
  pen: '<path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/><path d="m14.5 5.5 3 3"/>',
  square: '<rect x="4" y="5" width="16" height="14" rx="2"/>',
  highlighter: '<path d="m9 11-5 5v3h6l5-5"/><path d="m22 6-8.5 8.5-5-5L17 1"/>',
  eraser: '<path d="m7 21-4.3-4.3a1 1 0 0 1 0-1.4l10-10a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L12 20"/><path d="M7 21h14M5.5 12.5l6 6"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5L5 20"/>',
  signature: '<path d="M3 17c3-1 4.5-11 7.5-11 2 0-1 11 1.5 11 1.6 0 2.4-4 4-4 1.2 0 .8 3 2.5 3 1 0 1.8-1 2.5-2"/><path d="M3 21h18"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13M9 7V4h6v3"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  chevUp: '<path d="m6 15 6-6 6 6"/>',
  chevDown: '<path d="m6 9 6 6 6-6"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  rotL: '<path d="M3 4v5h5"/><path d="M3.5 13a8.5 8.5 0 1 0 2-7.5L3 9"/>',
  rotR: '<path d="M21 4v5h-5"/><path d="M20.5 13a8.5 8.5 0 1 1-2-7.5L21 9"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  filePlus: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6M12 12v6M9 15h6"/>',
  merge: '<rect x="3" y="3" width="11" height="14" rx="2"/><path d="M10 7h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2"/><path d="M15 12v5M12.5 14.5h5"/>',
  restore: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  alert: '<path d="M12 3 2 20h20Z"/><path d="M12 10v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
  download: '<path d="M12 4v11m-5-5 5 5 5-5"/><path d="M4 19h16"/>',
};
export function icon(name, cls = '') {
  return `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${P[name] || ''}</svg>`;
}
/** Вставляет иконки во все элементы с data-icon (иконка идёт первой). */
export function applyIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach(e => {
    e.querySelector(':scope > svg.i')?.remove();
    e.insertAdjacentHTML('afterbegin', icon(e.dataset.icon));
  });
}
export function setIcon(e, name) { e.dataset.icon = name; applyIcons(e.parentElement || e); }

/* ---------- уведомления ---------- */
export function toast(text, kind = 'info', ms) {
  const box = $('#toasts');
  const t = el('div', 'toast ' + kind, icon(kind === 'error' ? 'alert' : kind === 'ok' ? 'check' : kind === 'warn' ? 'alert' : 'info'));
  t.append(el('span', '', null));
  t.lastChild.textContent = text;
  box.append(t);
  const close = () => { t.classList.add('out'); setTimeout(() => t.remove(), 260); };
  t.addEventListener('click', close);
  setTimeout(close, ms ?? (kind === 'error' ? 7000 : 3500));
  while (box.children.length > 4) box.firstChild.remove();
}

/** Диалог подтверждения: resolves true/false. */
export function ask(title, text, { ok = 'OK', cancel = 'Отмена', danger = false } = {}) {
  const d = $('#askDialog');
  $('#askTitle').textContent = title;
  $('#askText').textContent = text || '';
  $('#askOk').textContent = ok;
  $('#askCancel').textContent = cancel;
  $('#askCancel').hidden = !cancel;
  $('#askOk').style.background = danger ? 'var(--danger)' : '';
  d.returnValue = '';
  d.showModal();
  $('#askOk').focus();
  return new Promise(res => d.addEventListener('close', () => res(d.returnValue === 'ok'), { once: true }));
}

let busyN = 0;
export async function busy(text, fn) {
  busyN++;
  $('#busyText').textContent = text;
  const timer = setTimeout(() => { if (busyN) $('#busy').hidden = false; }, 250);   // короткие операции без мигания
  try { return await fn(); }
  finally { if (--busyN === 0) { clearTimeout(timer); $('#busy').hidden = true; } }
}

/* ---------- матрицы и байты ---------- */
export const enc = s => new TextEncoder().encode(s);
export const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2],
                              m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
export const applyM = (m, x, y) => [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
export function invert(m) {
  const d = m[0] * m[3] - m[1] * m[2];
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
}
export function concatBytes(parts, sep) {
  const total = parts.reduce((s, p) => s + p.length + (sep != null ? 1 : 0), 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; if (sep != null) out[o++] = sep; }
  return out;
}
export const num = v => { const r = Math.round(v * 1000) / 1000; return Object.is(r, -0) ? '0' : String(r); };
export const hexColor = c => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
export const rgbOf = hex => [1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16));
