// Панель страниц: миниатюры, переход по клику, перетаскивание для смены порядка, меню страницы,
// пустая страница и вставка страниц из других PDF.
import { state } from './state.js';
import { $, el, icon, toast, busy, applyIcons } from './util.js';
import { openDoc } from './pdfjs.js';
import {
  makePage, syncPageDom, pushHistory, scrollToPage, rotatePage, deletePage, restorePage, drawAnnots, livePages,
  saveAs, outputName, layoutPage,
} from './app.js';
import { closeTextEditor } from './textedit.js';

const THUMB_W = 132;
const thumbsBox = $('#thumbs');
let queue = [], working = false;

const thumbObserver = new IntersectionObserver(entries => {
  for (const en of entries) {
    const p = en.target._page;
    p.thumb.visible = en.isIntersecting;
    if (p.thumb.visible && !p.thumb.done) enqueue(p);
  }
}, { root: thumbsBox, rootMargin: '400px 0px' });

export function initSidebar() {
  $('#sidebarBtn').addEventListener('click', () => {
    document.body.classList.toggle('no-sidebar');
    try { localStorage.setItem('octo.sidebar', document.body.classList.contains('no-sidebar') ? '0' : '1'); } catch {}
  });
  try { if (localStorage.getItem('octo.sidebar') === '0') document.body.classList.add('no-sidebar'); } catch {}
  $('#addBlankBtn').addEventListener('click', () => insertBlank(state.current));
  $('#insertPdfBtn').addEventListener('click', () => pickInsert(state.current));
  $('#insertInput').addEventListener('change', async e => {
    const files = [...e.target.files];
    e.target.value = '';
    await insertFiles(files, insertAfter);
  });
  // PDF из проводника прямо в панель: вставка в это место
  thumbsBox.addEventListener('dragover', e => {
    if (!state.pdf) return;
    e.preventDefault();
    markDrop(e);
  });
  thumbsBox.addEventListener('dragleave', e => { if (!thumbsBox.contains(e.relatedTarget)) clearDrop(); });
  thumbsBox.addEventListener('drop', async e => {
    e.preventDefault();
    const at = dropIndex(e);
    clearDrop();
    if (dragged) { movePage(dragged, at); dragged = null; return; }
    const files = [...(e.dataTransfer?.files || [])].filter(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    if (files.length) await insertFiles(files, at - 1);
  });
  document.addEventListener('click', e => { if (!e.target.closest('#ctxmenu, [data-a=menu], [data-act=menu]')) $('#ctxmenu').hidden = true; });
  window.addEventListener('blur', () => { $('#ctxmenu').hidden = true; });
}

/* ---------- миниатюры ---------- */
export function buildThumb(p) {
  const t = el('div', 'thumb');
  t.tabIndex = 0;
  t.draggable = true;
  const img = el('div', 'thumb-img');
  const c = el('canvas');
  img.append(c);
  const acts = el('div', 'thumb-actions');
  acts.innerHTML = `<button data-a="rotr" title="Повернуть">${icon('rotR')}</button>
    <button data-a="menu" title="Действия со страницей">${icon('chevDown')}</button>`;
  const numEl = el('span', 'thumb-num');
  t.append(img, numEl, acts);
  if (p.src !== 0) t.append(el('span', 'badge', p.src.blank ? 'пустая' : 'вставлена'));
  t._page = p;
  p.thumb = { el: t, img, canvas: c, num: numEl, done: false, visible: false };
  t.addEventListener('click', e => {
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'rotr') { rotatePage(p, 90); return; }
    if (a === 'menu') { pageMenu(p, e.target.closest('button')); return; }
    scrollToPage(state.pages.indexOf(p));
    if (matchMedia('(max-width: 720px)').matches) document.body.classList.add('no-sidebar');
  });
  t.addEventListener('keydown', e => {
    if (e.key === 'Enter') scrollToPage(state.pages.indexOf(p));
    if (e.key === 'Delete') deletePage(p);
  });
  t.addEventListener('contextmenu', e => { e.preventDefault(); pageMenu(p, null, e.clientX, e.clientY); });
  t.addEventListener('dragstart', e => {
    dragged = p;
    t.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(p.uid));
  });
  t.addEventListener('dragend', () => { t.classList.remove('dragging'); dragged = null; clearDrop(); });
}

function sizeThumb(p) {
  const side = p.extraRot % 180 !== 0;
  const w = THUMB_W, h = Math.round(THUMB_W * (side ? p.baseW / p.baseH : p.baseH / p.baseW));
  Object.assign(p.thumb.img.style, { width: w + 'px', height: h + 'px' });
  const cw = side ? h : w, ch = side ? w : h;
  Object.assign(p.thumb.canvas.style, {
    width: cw + 'px', height: ch + 'px', position: 'absolute', left: (w - cw) / 2 + 'px', top: (h - ch) / 2 + 'px',
    transform: `rotate(${p.extraRot}deg)`,
  });
}

export function syncThumbs() {
  const live = new Set(state.pages);
  for (const t of [...thumbsBox.children]) if (!live.has(t._page)) { thumbObserver.unobserve(t); t.remove(); t._page.thumb.observed = false; t._page.thumb.visible = false; }
  let prev = null;
  state.pages.forEach((p, i) => {
    if (!p.thumb) buildThumb(p);
    const t = p.thumb.el;
    if ((prev ? prev.nextElementSibling : thumbsBox.firstElementChild) !== t) {
      if (prev) prev.after(t); else thumbsBox.prepend(t);
    }
    if (!p.thumb.observed) { thumbObserver.observe(t); p.thumb.observed = true; }
    p.thumb.num.textContent = String(i + 1);
    t.classList.toggle('deleted', p.deleted);
    t.title = p.deleted ? 'Удалена — откройте меню, чтобы вернуть' : `Страница ${i + 1}`;
    sizeThumb(p);
    prev = t;
  });
  markCurrentThumb(state.current);
}

export function markCurrentThumb(i) {
  state.pages.forEach((p, k) => p.thumb?.el.classList.toggle('current', k === i));
  const t = state.pages[i]?.thumb?.el;
  if (t && !document.body.classList.contains('no-sidebar')) {
    const r = t.getBoundingClientRect(), b = thumbsBox.getBoundingClientRect();
    if (r.top < b.top || r.bottom > b.bottom) t.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

/** Миниатюру надо перерисовать (soft — только из-за объектов поверх страницы: с задержкой). */
const softTimers = new Map();
export function invalidateThumb(p, soft = false) {
  if (!p.thumb) return;
  if (soft) {
    clearTimeout(softTimers.get(p));
    softTimers.set(p, setTimeout(() => { softTimers.delete(p); redraw(p); }, 500));
    return;
  }
  p.thumb.done = false;
  sizeThumb(p);
  if (p.thumb.visible) enqueue(p);
}

function enqueue(p) {
  if (!queue.includes(p)) queue.push(p);
  if (!working) work();
}

async function work() {
  working = true;
  while (queue.length) {
    const p = queue.shift();
    if (!p.thumb.visible || p.thumb.done || !state.allPages.has(p)) continue;
    try { await renderThumb(p); } catch (e) { if (e?.name !== 'RenderingCancelledException') console.warn(e); }
    await new Promise(r => setTimeout(r, 0));
  }
  working = false;
}

async function renderThumb(p) {
  const S = (THUMB_W * Math.min(2, window.devicePixelRatio || 1)) / (p.extraRot % 180 ? p.baseH : p.baseW);
  const viewport = p.pdfPage.getViewport({ scale: S });
  const c = document.createElement('canvas');
  c.width = Math.ceil(viewport.width); c.height = Math.ceil(viewport.height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await p.pdfPage.render({ canvasContext: ctx, viewport }).promise;
  p.thumb.base = c;
  p.thumb.scale = S;
  p.thumb.done = true;
  redraw(p);
}

function redraw(p) {
  const t = p.thumb;
  if (!t?.base) return;
  const c = t.canvas;
  c.width = t.base.width; c.height = t.base.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(t.base, 0, 0);
  drawAnnots(ctx, p.annots, t.scale);
}

/* ---------- перетаскивание ---------- */
let dragged = null;
function dropIndex(e) {
  const items = [...thumbsBox.children];
  for (let i = 0; i < items.length; i++) {
    const r = items[i].getBoundingClientRect();
    if (e.clientY < r.top + r.height / 2) return i;
  }
  return items.length;
}
function markDrop(e) {
  clearDrop();
  const i = dropIndex(e), items = [...thumbsBox.children];
  if (i < items.length) items[i].classList.add('drop-before');
  else items.at(-1)?.classList.add('drop-after');
}
function clearDrop() { thumbsBox.querySelectorAll('.drop-before, .drop-after').forEach(t => t.classList.remove('drop-before', 'drop-after')); }

export function movePage(p, to) {
  const from = state.pages.indexOf(p);
  if (from < 0) return;
  if (to > from) to--;
  if (to === from) return;
  closeTextEditor(true);
  pushHistory();
  state.pages.splice(from, 1);
  state.pages.splice(to, 0, p);
  syncPageDom();
  scrollToPage(to, false);
}

/* ---------- новые страницы ---------- */
let insertAfter = 0;
function pickInsert(after) {
  insertAfter = after;
  $('#insertInput').click();
}

async function addPages(src, pdf, after, count = pdf.numPages) {
  const added = [];
  for (let i = 0; i < count; i++) {
    const pg = await pdf.getPage(i + 1);
    added.push(makePage(src, i, pg, pg));
  }
  closeTextEditor(true);
  pushHistory();
  state.pages.splice(after + 1, 0, ...added);
  syncPageDom();
  added.forEach(layoutPage);
  scrollToPage(after + 1);
  return added;
}

export async function insertFiles(files, after) {
  if (!state.pdf || !files.length) return;
  let pos = after;
  for (const f of files) {
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const pdf = await busy('Добавляю страницы…', () => openDoc(bytes));
      const added = await addPages({ name: f.name, bytes, pdf }, pdf, pos);
      pos += added.length;
      toast(`Добавлено страниц из «${f.name}»: ${added.length}`, 'ok');
    } catch (e) {
      toast(`Не удалось добавить «${f.name}»: ${e.message}`, 'error');
    }
  }
}

export async function insertBlank(after) {
  if (!state.pdf) return;
  const ref = state.pages[after] || state.pages[0];
  const side = ref.extraRot % 180 !== 0;
  const w = side ? ref.baseH : ref.baseW, h = side ? ref.baseW : ref.baseH;
  const d = await window.PDFLib.PDFDocument.create();
  d.addPage([w, h]);
  const bytes = await d.save();
  const pdf = await openDoc(bytes);
  await addPages({ name: 'blank', blank: true, bytes, pdf }, pdf, after);
}

async function duplicate(p) {
  const i = state.pages.indexOf(p);
  const copy = makePage(p.src, p.index, p.pdfPage, p.origPage);
  copy.extraRot = p.extraRot;
  closeTextEditor(true);
  pushHistory();
  copy.annots = p.annots.map(a => ({ ...a, points: a.points?.map(q => ({ ...q })) }));
  state.pages.splice(i + 1, 0, copy);
  syncPageDom();
  layoutPage(copy);
}

/* ---------- меню страницы ---------- */
export function pageMenu(p, anchor, x, y) {
  const m = $('#ctxmenu');
  const i = state.pages.indexOf(p), n = state.pages.length;
  const items = p.deleted
    ? [['restore', 'Вернуть страницу', () => restorePage(p)]]
    : [
        ['rotL', 'Повернуть влево', () => rotatePage(p, -90)],
        ['rotR', 'Повернуть вправо', () => rotatePage(p, 90)],
        ['copy', 'Дублировать', () => duplicate(p)],
        '-',
        ['chevUp', 'Переместить выше', () => movePage(p, i - 1), i === 0],
        ['chevDown', 'Переместить ниже', () => movePage(p, i + 2), i >= n - 1],
        '-',
        ['filePlus', 'Пустая страница после', () => insertBlank(i)],
        ['merge', 'Вставить PDF после…', () => pickInsert(i)],
        ['download', 'Сохранить эту страницу отдельно…', () => saveAs([p], outputName().replace(/\.pdf$/i, `_стр${i + 1}.pdf`))],
        '-',
        ['trash', 'Удалить страницу', () => deletePage(p), livePages().length <= 1, 'danger'],
      ];
  m.replaceChildren();
  for (const it of items) {
    if (it === '-') { m.append(el('hr')); continue; }
    const [ic, label, fn, disabled, cls] = it;
    const b = el('button', cls || '', icon(ic));
    b.append(label);
    b.disabled = !!disabled;
    b.addEventListener('click', () => { m.hidden = true; fn(); });
    m.append(b);
  }
  m.hidden = false;
  const r = anchor?.getBoundingClientRect();
  const px = x ?? r.left, py = y ?? r.bottom + 4;
  const mw = m.offsetWidth, mh = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(px, innerWidth - mw - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(py, innerHeight - mh - 8)) + 'px';
  setTimeout(() => m.querySelector('button:not(:disabled)')?.focus(), 0);
}
