// OCTO PDF Editor — ядро: открытие, показ страниц, инструменты, масштаб, история, клавиатура.
import { state, ui, history, HINTS } from './state.js';
import { $, $$, el, dpr, measureCtx, clamp, toast, ask, busy, applyIcons, setIcon, icon } from './util.js';
import { openDoc, pdfjsLib } from './pdfjs.js';
import { VERSION } from './version.js';
import { getTextModel, tmOf, pdfTextAt, targetXs, caretIndex, origLibDoc } from './pdftext.js';
import {
  openTextEditor, closeTextEditor, updateTextHover, clearHover, handleTextClick, setCaret, caretTarget, typingTarget,
  typeIntoDocument, rebuildWorking, cancelRebuild, editSignature, deleteSelectedText, textFont, textBaseline, LH,
} from './textedit.js';
import { initSidebar, buildThumb, syncThumbs, invalidateThumb as thumbDirty, markCurrentThumb, pageMenu } from './sidebar.js';
import { initSearch, decorateSearch, closeSearch, searchOpen } from './search.js';
import { initSignature } from './signature.js';
import { initPlatform, platform } from './platform.js';
import { buildPdf } from './export.js';

const viewer = $('#viewer');
const SHAPES = ['rect', 'highlight', 'whiteout'];
const MAX_PIXELS = 16e6;   // предел холста одной страницы (память телефонов)
let uid = 0;

export const hint = t => { $('#status').textContent = t; };
export const invalidateThumb = p => thumbDirty(p);
export const livePages = () => state.pages.filter(p => !p.deleted);

/* ---------- открытие ---------- */
export async function openBytes(bytes, name) {
  if (state.dirty && !(await ask('Открыть другой файл?', 'Несохранённые изменения будут потеряны.', { ok: 'Открыть', danger: true }))) return false;
  return loadPdf(bytes, name);
}

async function openFile(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { toast('Выберите файл в формате PDF.', 'warn'); return; }
  await openBytes(new Uint8Array(await file.arrayBuffer()), file.name);
}

const observer = new IntersectionObserver(entries => {
  for (const en of entries) {
    const p = en.target._page;
    if (!p) continue;
    p.visible = en.isIntersecting;
    if (p.visible) { clearTimeout(p.releaseTimer); renderPage(p); if (p.overlayDirty) drawOverlay(p); }
    else p.releaseTimer = setTimeout(() => releasePage(p), 1500);
  }
}, { root: viewer, rootMargin: '1200px 0px' });

export function makePage(src, index, pdfPage, origPage) {
  const vp = pdfPage.getViewport({ scale: 1 });
  const p = { uid: ++uid, src, index, pdfPage, origPage, baseW: vp.width, baseH: vp.height, extraRot: 0, deleted: false,
              annots: [], visible: false, renderedKey: null, rendering: null, renderTask: null, els: null };
  state.allPages.add(p);
  return p;
}

export async function loadPdf(bytes, name) {
  let pdf;
  try {
    pdf = await busy('Открываю файл…', () => openDoc(bytes));
  } catch (e) {
    toast(e?.name === 'PasswordException'
      ? 'Файл защищён паролем. Снимите защиту в программе, где он создан, и откройте снова.'
      : 'Не удалось открыть PDF: ' + e.message, 'error');
    return false;
  }
  closeTextEditor(false);
  closeSearch();
  for (const p of state.allPages) { p.renderTask?.cancel(); p.textLayer?.cancel(); }
  if (state.pdf && state.pdf !== state.origPdf) state.pdf.destroy();
  if (state.origPdf) state.origPdf.destroy();
  for (const p of state.allPages) if (p.src && p.src.pdf && !p.src.destroyed) { p.src.destroyed = true; p.src.pdf.destroy(); }
  cancelRebuild();
  observer.disconnect();
  viewer.querySelectorAll('.page-wrap').forEach(w => w.remove());
  $('#empty').hidden = true;
  Object.assign(state, { name, bytes, pdf, pages: [], mainPages: [], allPages: new Set(), selected: null, dirty: false,
                         origBytes: bytes, origPdf: pdf, origLib: null, edits: [], rebuilding: null, hover: null,
                         hoverKey: null, caret: null, fontInfo: new Map(), current: 0 });
  history.undo.length = history.redo.length = 0;
  $('#fileName').value = name.replace(/\.pdf$/i, '') + '_edited.pdf';
  $('#docTitle').hidden = false;
  document.title = name + ' — OCTO PDF Editor';

  for (let i = 1; i <= pdf.numPages; i++) {
    const pdfPage = await pdf.getPage(i);
    const p = makePage(0, i - 1, pdfPage, pdfPage);
    state.mainPages.push(p);
    state.pages.push(p);
  }
  syncPageDom();
  if (state.zoomMode) applyZoomMode(); else layoutAll();
  viewer.scrollTop = 0;
  for (const id of ['saveAsBtn', 'searchBtn', 'prevPage', 'nextPage', 'pageNum', 'shareBtn']) $('#' + id).disabled = false;
  updateUi();
  updatePager();
  hint(`Открыт «${name}» — страниц: ${pdf.numPages}. ` + HINTS[state.tool]);
  // зашифрованный файл pdf.js показывает, но переписать его содержимое нельзя
  origLibDoc().then(lib => {
    if (lib.isEncrypted) toast('Файл зашифрован владельцем. Просмотр работает, но сохранение правок может не получиться.', 'warn', 8000);
  }).catch(e => console.warn(e));
  return true;
}

/* ---------- страницы на экране ---------- */
function buildPageDom(p) {
  const wrap = el('div', 'page-wrap');
  const head = el('div', 'page-head', `<span class="num"></span><span class="spacer"></span>
    <button data-act="rotl" title="Повернуть влево">${icon('rotL')}</button>
    <button data-act="rotr" title="Повернуть вправо">${icon('rotR')}</button>
    <button data-act="del" title="Удалить страницу">${icon('trash')}</button>
    <button data-act="menu" title="Ещё действия со страницей">${icon('chevDown')}</button>`);
  const slot = el('div', 'page-slot');
  const inner = el('div', 'page-inner loading');
  const pc = el('canvas', 'pdf-canvas blank');
  const oc = el('canvas', 'overlay');
  const delMask = el('div', 'del-mask', `Страница будет удалена при сохранении<button class="btn">${icon('restore')}Вернуть</button>`);
  const tl = el('div', 'textLayer');
  inner.append(pc, oc, tl);
  slot.append(inner, delMask);
  wrap.append(head, slot);
  p.els = { wrap, slot, inner, pc, oc, tl, num: head.querySelector('.num') };

  // Текст страницы лежит поверх холста правок. Если под курсором есть добавленный объект —
  // отдаём нажатие редактору, иначе браузер выделяет текст как обычно.
  const annotAt = e => {
    if (state.tool !== 'select') return false;
    const pt = getPos(e, p), sel = state.selected;
    return (sel && sel.page === p && resizable(sel.annot) && onHandle(sel.annot, pt)) || !!hitTest(p, pt);
  };
  let tap = null;
  tl.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    if (annotAt(e)) { setCaret(null); onDown(e, p); return; }
    if (state.selected) select(null);
    setCaret(p, getPos(e, p));
    tap = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY, t: Date.now() };
  });
  // на телефоне нет клавиатуры без поля ввода: короткое касание строки сразу открывает её правку
  tl.addEventListener('pointerup', e => {
    if (!tap) return;
    const short = Date.now() - tap.t < 350 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 8;
    tap = null;
    if (short && window.getSelection().isCollapsed) handleTouchEdit(p, getPos(e, p));
  });
  tl.addEventListener('pointermove', e => {
    if (ui.drag) return;
    if (e.target !== tl) e.target.style.cursor = annotAt(e) ? 'move' : '';
  });
  tl.addEventListener('dblclick', e => { if (annotAt(e)) onDbl(e, p); });

  head.addEventListener('click', e => {
    const act = e.target.closest('button')?.dataset.act;
    if (act === 'rotl') rotatePage(p, -90);
    if (act === 'rotr') rotatePage(p, 90);
    if (act === 'del') deletePage(p);
    if (act === 'menu') pageMenu(p, e.target.closest('button'));
  });
  delMask.querySelector('button').addEventListener('click', () => restorePage(p));

  oc.addEventListener('pointerdown', e => onDown(e, p));
  oc.addEventListener('pointermove', e => onMove(e, p));
  oc.addEventListener('pointerup', e => onUp(e, p));
  oc.addEventListener('pointercancel', e => onUp(e, p));
  oc.addEventListener('dblclick', e => onDbl(e, p));
  oc.addEventListener('pointerleave', () => { if (state.hover?.page === p) clearHover(); });
  wrap._page = p;
  buildThumb(p);
}

async function handleTouchEdit(p, pt) {
  await getTextModel(p);
  const t = pdfTextAt(p, pt, 1);
  if (t) handleTextClick(p, pt, null);
}

/** Приводит страницы на экране (и миниатюры) в соответствие с state.pages. */
export function syncPageDom() {
  const live = new Set(state.pages);
  for (const w of [...viewer.querySelectorAll('.page-wrap')]) {
    if (!live.has(w._page)) { observer.unobserve(w); w.remove(); w._page.observed = false; w._page.visible = false; releasePage(w._page); }
  }
  let prev = $('#empty');
  state.pages.forEach((p, i) => {
    if (!p.els) { buildPageDom(p); layoutPage(p); }
    if (prev.nextElementSibling !== p.els.wrap) prev.after(p.els.wrap);
    if (!p.observed) { observer.observe(p.els.wrap); p.observed = true; }
    p.els.num.textContent = `Страница ${i + 1} из ${state.pages.length}`;
    p.els.wrap.classList.toggle('deleted', p.deleted);
    prev = p.els.wrap;
  });
  syncThumbs();
  updatePager();
}

function layoutAll() { state.pages.forEach(layoutPage); scheduleRender(); }

export function layoutPage(p) {
  if (!p.els) return;
  const z = state.zoom, w = p.baseW * z, h = p.baseH * z;
  const side = p.extraRot % 180 !== 0;
  const sw = side ? h : w, sh = side ? w : h;
  const { slot, inner, pc, oc, tl, wrap } = p.els;
  slot.style.width = sw + 'px'; slot.style.height = sh + 'px';
  Object.assign(inner.style, { width: w + 'px', height: h + 'px', left: (sw - w) / 2 + 'px', top: (sh - h) / 2 + 'px',
                               transform: `rotate(${p.extraRot}deg)` });
  for (const c of [pc, oc]) { c.style.width = w + 'px'; c.style.height = h + 'px'; }
  tl.style.setProperty('--scale-factor', z);
  wrap.classList.toggle('deleted', p.deleted);
  drawOverlay(p);
}

/** Во сколько раз холст страницы больше её размера при масштабе 1 (с учётом экрана и предела памяти). */
function bitmapScale(p) {
  const s = state.zoom * dpr();
  return Math.min(s, Math.sqrt(MAX_PIXELS / (p.baseW * p.baseH)));
}

let renderTimer = 0;
function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => state.pages.filter(p => p.visible).forEach(p => { renderPage(p); drawOverlay(p); }), 160);
}

export async function renderPage(p) {
  if (!p.els) return;
  const key = `${bitmapScale(p).toFixed(4)}`;
  if (p.renderedKey === key || p.rendering === key) return;
  p.rendering = key;
  p.renderTask?.cancel();
  const viewport = p.pdfPage.getViewport({ scale: bitmapScale(p) });
  const c = el('canvas', 'pdf-canvas');
  c.width = Math.ceil(viewport.width); c.height = Math.ceil(viewport.height);
  c.style.width = p.baseW * state.zoom + 'px'; c.style.height = p.baseH * state.zoom + 'px';
  const task = p.pdfPage.render({ canvasContext: c.getContext('2d'), viewport });
  p.renderTask = task;
  try {
    await task.promise;
  } catch (e) {
    if (p.rendering === key) p.rendering = null;
    if (e?.name !== 'RenderingCancelledException') console.error(e);
    return;
  }
  if (p.renderTask !== task) return;
  p.renderTask = null; p.rendering = null; p.renderedKey = key;
  c.style.width = p.els.pc.style.width; c.style.height = p.els.pc.style.height;
  p.els.pc.replaceWith(c);
  p.els.pc = c;
  p.els.inner.classList.remove('loading');
  renderTextLayer(p);
}

/** Страница далеко за пределами экрана: освобождаем память её холстов. */
function releasePage(p) {
  if (p.visible || !p.els) return;
  p.renderTask?.cancel(); p.renderTask = null; p.rendering = null; p.renderedKey = null;
  p.textLayer?.cancel(); p.textLayer = null; p.textPage = null;
  const blank = el('canvas', 'pdf-canvas blank');
  blank.style.width = p.els.pc.style.width; blank.style.height = p.els.pc.style.height;
  p.els.pc.replaceWith(blank); p.els.pc = blank;
  p.els.oc.width = p.els.oc.height = 0;
  p.els.tl.replaceChildren();
  p.els.inner.classList.add('loading');
  p.overlayDirty = true;
}

async function renderTextLayer(p) {
  const page = p.pdfPage;
  if (p.textPage === page && p.els.tl.childElementCount) return;
  p.textLayer?.cancel();
  const tl = p.els.tl;
  tl.replaceChildren();
  tl.style.setProperty('--scale-factor', state.zoom);
  const layer = new pdfjsLib.TextLayer({ textContentSource: page.streamTextContent(), container: tl,
                                         viewport: page.getViewport({ scale: state.zoom }) });
  p.textLayer = layer;
  try {
    await layer.render();
    if (p.textLayer !== layer) return;
    tl.append(el('div', 'endOfContent'));
    p.textPage = page;
    decorateSearch(p);
  } catch (e) {
    if (e?.name !== 'AbortException') console.error(e);
  }
}

/* ---------- добавленные объекты ---------- */
function norm(a) {
  return { x: Math.min(a.x, a.x + a.w), y: Math.min(a.y, a.y + a.h), w: Math.abs(a.w), h: Math.abs(a.h) };
}

export function drawAnnots(ctx, annots, s) {
  for (const a of annots) {
    if (a.editing) continue;
    ctx.save();
    ctx.setTransform(s, 0, 0, s, 0, 0);
    if (SHAPES.includes(a.type) || a.type === 'image') {
      const b = norm(a);
      if (a.type === 'rect') { ctx.strokeStyle = a.color; ctx.lineWidth = a.width; ctx.strokeRect(b.x, b.y, b.w, b.h); }
      if (a.type === 'whiteout') { ctx.fillStyle = '#fff'; ctx.fillRect(b.x, b.y, b.w, b.h); }
      if (a.type === 'highlight') { ctx.globalAlpha = 0.35; ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = a.color; ctx.fillRect(b.x, b.y, b.w, b.h); }
      if (a.type === 'image') ctx.drawImage(a.img, b.x, b.y, b.w, b.h);
    } else if (a.type === 'pen') {
      ctx.strokeStyle = a.color; ctx.lineWidth = a.width; ctx.lineCap = ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(a.points[0].x, a.points[0].y);
      for (const q of a.points.slice(1)) ctx.lineTo(q.x, q.y);
      if (a.points.length === 1) ctx.lineTo(a.points[0].x + 0.01, a.points[0].y);
      ctx.stroke();
    } else if (a.type === 'text') {
      ctx.fillStyle = a.color; ctx.font = textFont(a.size); ctx.textBaseline = 'alphabetic';
      a.text.split('\n').forEach((line, i) => ctx.fillText(line, a.x, textBaseline(a, i)));
    }
    ctx.restore();
  }
}

export function bounds(a) {
  if (a.type === 'text') {
    measureCtx.font = textFont(a.size);
    const lines = a.text.split('\n');
    const w = Math.max(a.size * 0.5, ...lines.map(l => measureCtx.measureText(l).width));
    return { x: a.x, y: a.y, w, h: lines.length * a.size * LH };
  }
  if (a.type === 'pen') {
    const xs = a.points.map(q => q.x), ys = a.points.map(q => q.y), r = a.width / 2;
    const x = Math.min(...xs) - r, y = Math.min(...ys) - r;
    return { x, y, w: Math.max(...xs) + r - x, h: Math.max(...ys) + r - y };
  }
  return norm(a);
}

const resizable = a => SHAPES.includes(a.type) || a.type === 'image';
const handleSize = () => (matchMedia('(pointer: coarse)').matches ? 16 : 9) / state.zoom;

export function drawOverlay(p) {
  if (!p?.els) return;
  if (!p.visible) { p.overlayDirty = true; thumbDirty(p, true); return; }
  p.overlayDirty = false;
  const c = p.els.oc, s = bitmapScale(p);
  const W = Math.round(p.baseW * s), H = Math.round(p.baseH * s);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const ctx = c.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  drawAnnots(ctx, p.annots, s);
  const z = state.zoom, px = 1 / z;
  const hv = state.hover;
  if (hv && hv.page === p && !ui.textEditor) {
    const b = hv.box;
    ctx.setTransform(s, 0, 0, s, 0, 0);
    ctx.fillStyle = 'rgba(37,99,235,.08)'; ctx.fillRect(b.x - 1, b.y - 1, b.w + 2, b.h + 2);
    ctx.strokeStyle = 'rgba(37,99,235,.9)'; ctx.lineWidth = px; ctx.setLineDash([3 * px, 2 * px]);
    ctx.strokeRect(b.x - 1, b.y - 1, b.w + 2, b.h + 2); ctx.setLineDash([]);
  }
  const cr = state.caret;
  if (cr && cr.p === p && tmOf(p) && !ui.textEditor && state.tool === 'select' && window.getSelection().isCollapsed) {
    const t = pdfTextAt(p, cr.pt, 3);
    if (t) {
      const xs = targetXs(t), x = xs[caretIndex(xs, cr.pt.x)];
      ctx.setTransform(s, 0, 0, s, 0, 0);
      ctx.fillStyle = '#2563eb';
      ctx.fillRect(x - 0.6 * px, t.box.y, 1.2 * px, t.box.h);
    }
  }
  const sel = state.selected;
  if (sel && sel.page === p && !sel.annot.editing) {
    const b = bounds(sel.annot), pad = 3 * px;
    ctx.setTransform(s, 0, 0, s, 0, 0);
    ctx.strokeStyle = '#2563eb'; ctx.lineWidth = px;
    ctx.setLineDash([4 * px, 3 * px]);
    ctx.strokeRect(b.x - pad, b.y - pad, b.w + 2 * pad, b.h + 2 * pad);
    ctx.setLineDash([]);
    if (resizable(sel.annot)) {
      const hs = handleSize();
      ctx.fillStyle = '#fff'; ctx.fillRect(b.x + b.w - hs / 2, b.y + b.h - hs / 2, hs, hs);
      ctx.strokeRect(b.x + b.w - hs / 2, b.y + b.h - hs / 2, hs, hs);
    }
  }
  thumbDirty(p, true);
}

/* ---------- мышь и касания ---------- */
export function getPos(e, p) {
  const r = p.els.inner.getBoundingClientRect();
  const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
  const a = -p.extraRot * Math.PI / 180;
  const rx = dx * Math.cos(a) - dy * Math.sin(a), ry = dx * Math.sin(a) + dy * Math.cos(a);
  return { x: rx / state.zoom + p.baseW / 2, y: ry / state.zoom + p.baseH / 2 };
}

function distToSeg(pt, a, b) {
  const vx = b.x - a.x, vy = b.y - a.y, len = vx * vx + vy * vy;
  const t = len ? Math.max(0, Math.min(1, ((pt.x - a.x) * vx + (pt.y - a.y) * vy) / len)) : 0;
  return Math.hypot(pt.x - (a.x + t * vx), pt.y - (a.y + t * vy));
}

export function hitTest(p, pt) {
  const tol = 4 / state.zoom;
  for (let i = p.annots.length - 1; i >= 0; i--) {
    const a = p.annots[i];
    if (a.type === 'pen') {
      const t = Math.max(a.width / 2, tol * 1.5);
      if (a.points.length === 1 && Math.hypot(pt.x - a.points[0].x, pt.y - a.points[0].y) < t) return a;
      for (let j = 1; j < a.points.length; j++) if (distToSeg(pt, a.points[j - 1], a.points[j]) < t) return a;
    } else {
      const b = bounds(a);
      if (pt.x >= b.x - tol && pt.x <= b.x + b.w + tol && pt.y >= b.y - tol && pt.y <= b.y + b.h + tol) return a;
    }
  }
  return null;
}

function onHandle(a, pt) {
  const b = bounds(a), hs = handleSize();
  return Math.abs(pt.x - (b.x + b.w)) <= hs && Math.abs(pt.y - (b.y + b.h)) <= hs;
}

function onDown(e, p) {
  if (e.button !== 0 || p.deleted) return;
  if (ui.textEditor) { closeTextEditor(true); e.preventDefault(); return; }
  const pt = getPos(e, p), t = state.tool;
  if (t === 'select' && e.pointerType === 'touch' && !hitTest(p, pt) && !state.selected) return;   // прокрутка пальцем
  e.preventDefault();

  if (t === 'select') {
    const sel = state.selected;
    if (sel && sel.page === p && resizable(sel.annot) && onHandle(sel.annot, pt)) {
      ui.drag = { mode: 'resize', p, a: sel.annot, start: pt, orig: norm(sel.annot), snap: snapshot(), moved: false };
    } else {
      const a = hitTest(p, pt);
      select(a ? { page: p, annot: a } : null);
      window.getSelection().removeAllRanges();
      setCaret(a ? null : p, pt);
      if (a) ui.drag = { mode: 'move', p, a, start: pt, orig: cloneAnnot(a), snap: snapshot(), moved: false };
    }
  } else if (t === 'text') {
    // поле ввода открываем по отпусканию кнопки, иначе оно перехватит конец клика и потеряет фокус
    ui.drag = { mode: 'textClick', p, a: hitTest(p, pt), start: pt };
  } else if (t === 'pen') {
    pushHistory();
    const a = { type: 'pen', color: state.color, width: state.lineWidth, points: [pt] };
    p.annots.push(a);
    ui.drag = { mode: 'pen', p, a };
  } else if (SHAPES.includes(t)) {
    pushHistory();
    const a = { type: t, color: state.color, width: state.lineWidth, x: pt.x, y: pt.y, w: 0, h: 0 };
    p.annots.push(a);
    ui.drag = { mode: 'shape', p, a };
  } else if (t === 'placeImage' && state.pendingImage) {
    const img = state.pendingImage;
    let w = img.naturalWidth, h = img.naturalHeight;
    const max = Math.min(img.isSignature ? 180 : 250, p.baseW * 0.6);
    if (w > max) { h *= max / w; w = max; }
    pushHistory();
    const a = { type: 'image', img, x: pt.x - w / 2, y: pt.y - h / 2, w, h };
    p.annots.push(a);
    state.pendingImage = null;
    setTool('select');
    select({ page: p, annot: a });
    return;
  }
  if (ui.drag) try { p.els.oc.setPointerCapture(e.pointerId); } catch {}
  drawOverlay(p);
}

function onMove(e, p) {
  const pt = getPos(e, p);
  const d = ui.drag;
  if (!d || d.p !== p) { if (e.pointerType === 'mouse') updateCursor(p, pt); return; }
  const a = d.a;
  if (d.mode === 'textClick') return;
  if ((d.mode === 'move' || d.mode === 'resize') && !d.moved) {
    history.undo.push(d.snap); history.redo.length = 0; d.moved = true; setDirty(true); updateUi();
  }
  const dx = pt.x - (d.start?.x ?? 0), dy = pt.y - (d.start?.y ?? 0);
  if (d.mode === 'move') {
    if (a.type === 'pen') a.points = d.orig.points.map(q => ({ x: q.x + dx, y: q.y + dy }));
    else { a.x = d.orig.x + dx; a.y = d.orig.y + dy; }
  } else if (d.mode === 'resize') {
    const o = d.orig;
    a.x = o.x; a.y = o.y;
    a.w = Math.max(4, o.w + dx);
    a.h = (a.type === 'image' && !e.shiftKey) ? a.w * o.h / o.w : Math.max(4, o.h + dy);
  } else if (d.mode === 'pen') {
    const last = a.points.at(-1);
    if (Math.hypot(pt.x - last.x, pt.y - last.y) > 0.6 / state.zoom) a.points.push(pt);
  } else if (d.mode === 'shape') {
    a.w = pt.x - a.x; a.h = pt.y - a.y;
  }
  drawOverlay(p);
}

function onUp(e, p) {
  const d = ui.drag;
  if (!d) return;
  ui.drag = null;
  if (d.mode === 'textClick') {
    if (e.type === 'pointerup') handleTextClick(p, d.start, d.a);
    return;
  }
  if (d.mode === 'shape') {
    Object.assign(d.a, norm(d.a));
    if (d.a.w < 3 && d.a.h < 3) {   // случайный клик — не создаём объект
      p.annots.splice(p.annots.indexOf(d.a), 1);
      history.undo.pop(); updateUi();
    }
  }
  drawOverlay(p);
}

function onDbl(e, p) {
  if (state.tool !== 'select') return;
  const a = hitTest(p, getPos(e, p));
  if (a && a.type === 'text') openTextEditor(p, a.x, a.y, a);
}

function updateCursor(p, pt) {
  if (state.tool === 'text') updateTextHover(p, pt);
  if (state.tool !== 'select') { p.els.oc.style.cursor = ''; return; }
  const sel = state.selected;
  let c = 'default';
  if (sel && sel.page === p && resizable(sel.annot) && onHandle(sel.annot, pt)) c = 'nwse-resize';
  else if (hitTest(p, pt)) c = 'move';
  p.els.oc.style.cursor = c;
}

/* ---------- инструменты ---------- */
// Если в документе выделен текст: «Маркер» закрашивает выделенные строки, «Замазка» — скрывает их.
export function selectionRectsByPage() {
  const s = window.getSelection();
  if (!s || s.isCollapsed || !s.rangeCount) return null;
  const res = new Map();
  for (const p of state.pages) {
    if (p.deleted || !p.els || !s.containsNode(p.els.tl, true)) continue;
    const rects = [];
    for (let i = 0; i < s.rangeCount; i++) {
      for (const r of s.getRangeAt(i).getClientRects()) {
        if (r.width < 1 || r.height < 1) continue;
        const a = getPos({ clientX: r.left, clientY: r.top }, p);
        const b = getPos({ clientX: r.right, clientY: r.bottom }, p);
        const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
        if (x < -2 || y < -2 || x + w > p.baseW + 2 || y + h > p.baseH + 2) continue;   // только эта страница
        rects.push({ x, y, w, h });
      }
    }
    if (rects.length) res.set(p, rects);
  }
  return res.size ? res : null;
}

function annotateSelection(type) {
  const byPage = selectionRectsByPage();
  if (!byPage) return false;
  window.getSelection().removeAllRanges();
  return annotateRects(byPage, type);
}

export function annotateRects(byPage, type) {
  const added = [], pad = type === 'whiteout' ? 1 : 0;
  for (const [p, rects] of byPage) for (const r of rects) {
    added.push({ p, a: { type, color: state.color, width: state.lineWidth,
                         x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad } });
  }
  if (!added.length) return false;
  pushHistory();
  for (const { p, a } of added) p.annots.push(a);
  new Set(added.map(x => x.p)).forEach(drawOverlay);
  toast(type === 'whiteout' ? `Скрыто фрагментов: ${added.length}. Ctrl+Z — вернуть.` : `Выделено маркером: ${added.length}.`, 'ok');
  return true;
}

export function setTool(t) {
  if (t === 'image') { if (state.pdf) $('#imageInput').click(); return; }
  if (t === 'signature') { if (state.pdf) document.dispatchEvent(new Event('octo:signature')); return; }
  if ((t === 'highlight' || t === 'whiteout') && annotateSelection(t)) return;
  closeTextEditor(true);
  state.tool = t;
  if (t !== 'placeImage') state.pendingImage = null;
  $$('#tools .tool').forEach(b =>
    b.classList.toggle('active', b.dataset.tool === t || (t === 'placeImage' && b.dataset.tool === (state.pendingImage?.isSignature ? 'signature' : 'image'))));
  viewer.dataset.tool = t;
  clearHover();
  setCaret(null);
  if (t === 'text') state.pages.filter(p => p.visible).forEach(getTextModel);
  if (t !== 'select') select(null);
  updateUi();
  if (state.pdf) hint(HINTS[t]);
}

export function placeImage(img) {
  state.pendingImage = img;
  setTool('placeImage');
  state.pendingImage = img;   // setTool сбрасывает только для других инструментов
  $$('#tools .tool').forEach(b => b.classList.toggle('active', b.dataset.tool === (img.isSignature ? 'signature' : 'image')));
}

$('#imageInput').addEventListener('change', e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => placeImage(img);
    img.onerror = () => toast('Не удалось открыть изображение.', 'error');
    img.src = reader.result;
  };
  reader.readAsDataURL(f);
});

export function select(sel) {
  const prev = state.selected;
  state.selected = sel;
  state.propFor = null;
  if (prev) drawOverlay(prev.page);
  if (sel) {
    drawOverlay(sel.page);
    if (sel.annot.color) $('#color').value = sel.annot.color;
  }
  updateUi();
}

function deleteSelected() {
  const sel = state.selected;
  if (!sel) return;
  pushHistory();
  sel.page.annots.splice(sel.page.annots.indexOf(sel.annot), 1);
  select(null);
  drawOverlay(sel.page);
}

function isTextContext() {
  const a = state.selected?.annot;
  return a ? a.type === 'text' : state.tool === 'text';
}

function propHistory() {
  const a = state.selected?.annot;
  if (a && state.propFor !== a) { pushHistory(); state.propFor = a; }
}

$('#color').addEventListener('input', e => {
  state.color = e.target.value;
  const sel = state.selected;
  if (sel && sel.annot.type !== 'whiteout' && sel.annot.type !== 'image') {
    propHistory(); sel.annot.color = state.color; drawOverlay(sel.page);
  }
});

$('#size').addEventListener('input', e => {
  const v = Math.min(300, Math.max(1, parseFloat(e.target.value) || 1));
  const sel = state.selected;
  if (isTextContext()) state.fontSize = v; else state.lineWidth = v;
  if (sel) {
    const a = sel.annot;
    if (a.type === 'text') { propHistory(); a.size = v; }
    else if (a.type === 'pen' || a.type === 'rect') { propHistory(); a.width = v; }
    drawOverlay(sel.page);
  }
});

export function updateUi() {
  const a = state.selected?.annot;
  const txt = isTextContext();
  $('#sizeLabel').textContent = txt ? 'Шрифт' : 'Толщина';
  if (document.activeElement !== $('#size')) {
    $('#size').value = a ? (a.type === 'text' ? a.size : (a.width ?? state.lineWidth)) : (txt ? state.fontSize : state.lineWidth);
  }
  $('#undoBtn').disabled = !history.undo.length;
  $('#redoBtn').disabled = !history.redo.length;
  $('#deleteBtn').disabled = !a;
  $$('#tools .tool').forEach(b => { b.disabled = !state.pdf; });
  $('#dirtyDot').classList.toggle('on', state.dirty);
}

export function setDirty(v) {
  state.dirty = v;
  $('#dirtyDot').classList.toggle('on', v);
}

/* ---------- страницы: поворот, удаление, порядок ---------- */
export function rotatePage(p, deg) {
  closeTextEditor(true);
  pushHistory();
  p.extraRot = (p.extraRot + deg + 360) % 360;
  layoutPage(p);
  invalidateThumb(p);
}
export function deletePage(p) {
  closeTextEditor(true);
  if (livePages().length <= 1) { toast('Нельзя удалить последнюю страницу.', 'warn'); return; }
  pushHistory();
  p.deleted = true;
  if (state.selected?.page === p) select(null);
  syncPageDom();
  toast('Страница будет удалена при сохранении.', 'info');
}
export function restorePage(p) { pushHistory(); p.deleted = false; syncPageDom(); }

/* ---------- навигация ---------- */
function pageAtScroll() {
  const y = viewer.scrollTop + viewer.clientHeight * 0.35;
  let cur = 0;
  state.pages.forEach((p, i) => { if (p.els && p.els.wrap.offsetTop <= y) cur = i; });
  return cur;
}
let scrollRaf = 0;
viewer.addEventListener('scroll', () => {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; updatePager(); });
}, { passive: true });

export function updatePager() {
  const n = state.pages.length;
  const cur = n ? pageAtScroll() : 0;
  const changed = cur !== state.current;
  state.current = cur;
  if (document.activeElement !== $('#pageNum')) $('#pageNum').value = n ? String(cur + 1) : '–';
  $('#pageCount').textContent = '/ ' + n;
  $('#prevPage').disabled = !n || cur === 0;
  $('#nextPage').disabled = !n || cur >= n - 1;
  state.pages.forEach((p, i) => p.els?.wrap.classList.toggle('current', i === cur && n > 1));
  if (changed || !n) markCurrentThumb(cur);
}

export function scrollToPage(i, smooth = true) {
  const p = state.pages[clamp(i, 0, state.pages.length - 1)];
  if (!p?.els) return;
  const far = Math.abs(p.els.wrap.offsetTop - viewer.scrollTop) > viewer.clientHeight * 6;
  viewer.scrollTo({ top: p.els.wrap.offsetTop - 14, behavior: smooth && !far ? 'smooth' : 'auto' });
}

$('#prevPage').addEventListener('click', () => scrollToPage(state.current - 1));
$('#nextPage').addEventListener('click', () => scrollToPage(state.current + 1));
$('#pageNum').addEventListener('change', e => {
  const v = parseInt(e.target.value, 10);
  if (v >= 1) scrollToPage(v - 1);
  e.target.blur();
  updatePager();
});
$('#pageNum').addEventListener('focus', e => e.target.select());
$('#pageNum').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.dispatchEvent(new Event('change')); });

/* ---------- масштаб ---------- */
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

export function setZoom(z, anchor, keepMode = false) {
  z = clamp(Math.round(z * 1000) / 1000, 0.25, 5);
  if (!keepMode) state.zoomMode = null;
  if (z === state.zoom || !state.pages.length) { state.zoom = z; syncZoomSelect(); return; }
  if (ui.textEditor) closeTextEditor(true);
  const r = viewer.getBoundingClientRect();
  const ax = anchor ? anchor.x : r.left + viewer.clientWidth / 2;
  const ay = anchor ? anchor.y : r.top + viewer.clientHeight / 2;
  // точка под курсором остаётся на месте
  const p = state.pages[pageAtScroll()];
  let fx = 0.5, fy = 0, slotBefore;
  if (p?.els) {
    slotBefore = p.els.slot.getBoundingClientRect();
    fx = (ax - slotBefore.left) / slotBefore.width;
    fy = (ay - slotBefore.top) / slotBefore.height;
  }
  state.zoom = z;
  state.pages.forEach(layoutPage);
  if (p?.els) {
    const s = p.els.slot.getBoundingClientRect();
    viewer.scrollTop += s.top + fy * s.height - ay;
    viewer.scrollLeft += s.left + fx * s.width - ax;
  }
  syncZoomSelect();
  scheduleRender();
  updatePager();
}

function fitZoom(mode) {
  const ref = state.pages[state.current] || state.pages[0];
  if (!ref) return state.zoom;
  const side = ref.extraRot % 180 !== 0;
  const w = side ? ref.baseH : ref.baseW, h = side ? ref.baseW : ref.baseH;
  const pad = matchMedia('(max-width: 720px)').matches ? 18 : 52;
  const zw = (viewer.clientWidth - pad) / w;
  return mode === 'fit-page' ? Math.min(zw, (viewer.clientHeight - 60) / h) : zw;
}
function applyZoomMode() {
  if (!state.zoomMode) return;
  setZoom(fitZoom(state.zoomMode), null, true);
  layoutAll();
}

function syncZoomSelect() {
  const s = $('#zoom');
  [...s.options].filter(o => o.dataset.custom).forEach(o => o.remove());
  if (state.zoomMode) { s.value = state.zoomMode; return; }
  const v = String(state.zoom);
  if (![...s.options].some(o => o.value === v)) {
    const o = el('option'); o.value = v; o.textContent = Math.round(state.zoom * 100) + '%'; o.dataset.custom = '1';
    const after = [...s.options].find(x => parseFloat(x.value) > state.zoom);
    s.insertBefore(o, after || null);
  }
  s.value = v;
}

$('#zoom').addEventListener('change', e => {
  const v = e.target.value;
  if (v.startsWith('fit')) { state.zoomMode = v; applyZoomMode(); }
  else setZoom(parseFloat(v));
  e.target.blur();
});
const zoomStep = dir => {
  const z = state.zoom;
  setZoom(dir > 0 ? (ZOOM_STEPS.find(s => s > z + 1e-3) ?? z) : ([...ZOOM_STEPS].reverse().find(s => s < z - 1e-3) ?? z));
};
$('#zoomIn').addEventListener('click', () => zoomStep(1));
$('#zoomOut').addEventListener('click', () => zoomStep(-1));
viewer.addEventListener('wheel', e => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  setZoom(state.zoom * Math.exp(-e.deltaY * 0.0022), { x: e.clientX, y: e.clientY });
}, { passive: false });

// щипок двумя пальцами
let pinch = null;
const tdist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
const tmid = t => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
viewer.addEventListener('touchstart', e => {
  if (e.touches.length === 2 && state.pages.length) {
    pinch = { d0: tdist(e.touches), z0: state.zoom, raf: 0 };
    ui.drag = null;
    e.preventDefault();
  }
}, { passive: false });
viewer.addEventListener('touchmove', e => {
  if (!pinch || e.touches.length !== 2) return;
  e.preventDefault();
  const z = pinch.z0 * tdist(e.touches) / pinch.d0, m = tmid(e.touches);
  cancelAnimationFrame(pinch.raf);
  pinch.raf = requestAnimationFrame(() => setZoom(z, m));
}, { passive: false });
viewer.addEventListener('touchend', e => { if (e.touches.length < 2) pinch = null; });

new ResizeObserver(() => { if (state.zoomMode) applyZoomMode(); }).observe(viewer);

/* ---------- история (отмена/повтор) ---------- */
export function cloneAnnot(a) {
  const c = { ...a, editing: false };
  if (a.points) c.points = a.points.map(q => ({ ...q }));
  return c;
}
export function snapshot() {
  return {
    order: state.pages.map(p => ({ p, annots: p.annots.map(cloneAnnot), extraRot: p.extraRot, deleted: p.deleted })),
    edits: state.edits.map(e => ({ ...e, ops: [...e.ops], fill: [...e.fill] })),
  };
}
function restore(snap) {
  state.selected = null;
  const before = editSignature();
  state.edits = snap.edits.map(e => ({ ...e, ops: [...e.ops], fill: [...e.fill] }));
  const after = editSignature();
  const changed = new Set([...before.keys(), ...after.keys()].filter(k => before.get(k) !== after.get(k)));
  if (changed.size) rebuildWorking(changed);
  state.pages = snap.order.map(o => {
    const rot = o.p.extraRot !== o.extraRot;
    o.p.annots = o.annots.map(cloneAnnot); o.p.extraRot = o.extraRot; o.p.deleted = o.deleted;
    if (rot) invalidateThumb(o.p);
    return o.p;
  });
  syncPageDom();
  state.pages.forEach(layoutPage);
  updateUi();
}
export function pushHistory() {
  history.undo.push(snapshot());
  if (history.undo.length > 200) history.undo.shift();
  history.redo.length = 0;
  setDirty(true);
  updateUi();
}
function undo() {
  closeTextEditor(true);
  if (!history.undo.length) return;
  history.redo.push(snapshot());
  restore(history.undo.pop());
  setDirty(true);
}
function redo() {
  closeTextEditor(true);
  if (!history.redo.length) return;
  history.undo.push(snapshot());
  restore(history.redo.pop());
  setDirty(true);
}
$('#deleteBtn').addEventListener('click', deleteSelected);
$('#undoBtn').addEventListener('click', undo);
$('#redoBtn').addEventListener('click', redo);

/* ---------- клавиатура ---------- */
const TOOL_KEYS = { v: 'select', м: 'select', t: 'text', е: 'text', p: 'pen', з: 'pen', r: 'rect', к: 'rect',
                    h: 'highlight', р: 'highlight', w: 'whiteout', ц: 'whiteout', i: 'image', ш: 'image', s: 'signature', ы: 'signature' };
document.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (mod && (k === 's' || k === 'ы')) { e.preventDefault(); if (state.pdf) saveAs(); return; }
  if (mod && (k === 'o' || k === 'щ')) { e.preventDefault(); pickFile(); return; }
  if (mod && (k === 'f' || k === 'а')) { if (state.pdf) { e.preventDefault(); document.dispatchEvent(new Event('octo:search')); } return; }
  if (e.key === 'F1') { e.preventDefault(); $('#helpDialog').showModal(); return; }
  if (e.target.closest?.('dialog')) return;
  if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); zoomStep(1); return; }
  if (mod && (e.key === '-' || e.key === '_')) { e.preventDefault(); zoomStep(-1); return; }
  if (mod && e.key === '0') { e.preventDefault(); setZoom(1); return; }
  if (e.target.matches('input, textarea, select')) return;
  if (mod && (k === 'z' || k === 'я')) { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && (k === 'y' || k === 'н')) { e.preventDefault(); redo(); }
  else if ((k === 'delete' || k === 'backspace') && state.selected) { e.preventDefault(); deleteSelected(); }
  else if ((k === 'delete' || k === 'backspace') && state.pdf && !window.getSelection().isCollapsed) {
    e.preventDefault();
    deleteSelectedText();
  }
  else if ((k === 'delete' || k === 'backspace') && state.tool === 'select' && caretTarget()) {
    e.preventDefault();
    typeIntoDocument('', k === 'backspace' ? 'back' : 'fwd');
  }
  else if (k === 'escape') {
    if (searchOpen()) { closeSearch(); return; }
    select(null); setCaret(null); if (state.tool !== 'select') setTool('select');
  }
  else if (state.pdf && state.tool === 'select' && !mod && !e.altKey && e.key.length === 1 &&
           !e.target.closest?.('header, nav') && typingTarget()) {
    e.preventDefault();
    typeIntoDocument(e.key);
  }
  else if (state.pdf && !mod && !e.altKey && TOOL_KEYS[k]) { e.preventDefault(); setTool(TOOL_KEYS[k]); }
  else if (state.pdf && !mod && (e.key === 'PageDown' || e.key === 'PageUp')) {
    e.preventDefault(); scrollToPage(state.current + (e.key === 'PageDown' ? 1 : -1));
  }
  else if (state.pdf && !mod && (e.key === 'Home' || e.key === 'End')) {
    e.preventDefault(); scrollToPage(e.key === 'Home' ? 0 : state.pages.length - 1, false);
  }
});

window.addEventListener('beforeunload', e => { if (state.dirty && !platform.android) { e.preventDefault(); e.returnValue = ''; } });

/* ---------- файл: открыть, перетащить, сохранить ---------- */
function pickFile() {
  if (platform.android?.pickFile) platform.android.pickFile();
  else $('#fileInput').click();
}
$('#openBtn').addEventListener('click', pickFile);
$('#welcomeOpen').addEventListener('click', pickFile);
$('#fileInput').addEventListener('change', e => { openFile(e.target.files[0]); e.target.value = ''; });
let dragDepth = 0;
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragenter', e => { if (hasFiles(e)) { dragDepth++; document.body.classList.add('dragging'); } });
document.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
document.addEventListener('dragleave', e => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
document.addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  if (e.target.closest?.('#sidebar')) return;   // туда — вставка страниц (sidebar.js)
  const f = [...e.dataTransfer.files].find(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (f) openFile(f); else toast('Перетащите файл PDF.', 'warn');
});

export function outputName() {
  let name = $('#fileName').value.trim() || 'document.pdf';
  name = name.replace(/[\\/:*?"<>|]/g, '_');
  if (!/\.pdf$/i.test(name)) name += '.pdf';
  return name;
}

async function makeBytes(pages) {
  closeTextEditor(true);
  await state.rebuilding;
  return buildPdf(pages);
}

export async function saveAs(pages, suggested) {
  if (!state.bytes) return;
  let name = suggested || outputName();
  // Диалог «Сохранить как» (Chrome/Edge). На Android — системный диалог, в других браузерах — скачивание.
  let handle = null;
  if (!platform.android && window.showSaveFilePicker) {
    try {
      handle = await window.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: 'PDF документ', accept: { 'application/pdf': ['.pdf'] } }],
      });
    } catch (e) {
      if (e.name === 'AbortError') return;
      handle = null;
    }
  }
  $('#saveAsBtn').disabled = true;
  try {
    const bytes = await busy('Сохраняю…', () => makeBytes(pages));
    if (platform.android) {
      const ok = await platform.android.save(bytes, name);
      if (!ok) return;
    } else if (handle) {
      const w = await handle.createWritable();
      await w.write(bytes); await w.close();
      name = handle.name;
    } else {
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const a = el('a'); a.href = url; a.download = name;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 20000);
    }
    if (!pages) { setDirty(false); $('#fileName').value = name; }
    toast(`Сохранено: ${name}`, 'ok');
    hint(`Сохранено: ${name}`);
  } catch (e) {
    console.error(e);
    toast('Ошибка при сохранении: ' + e.message, 'error');
  } finally {
    $('#saveAsBtn').disabled = false;
  }
}
$('#saveAsBtn').addEventListener('click', () => saveAs());

async function share() {
  try {
    const bytes = await busy('Готовлю файл…', () => makeBytes());
    await platform.share(bytes, outputName());
  } catch (e) {
    if (e?.name !== 'AbortError') toast('Не удалось поделиться: ' + e.message, 'error');
  }
}
$('#shareBtn').addEventListener('click', share);

/* ---------- тема, справка ---------- */
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('octo.theme', t); } catch {}
  setIcon($('#themeBtn'), t === 'dark' ? 'sun' : 'moon');
  document.querySelector('meta[name=theme-color]').content = t === 'dark' ? '#16171c' : '#ffffff';
  platform.android?.setTheme?.(t);
}
$('#themeBtn').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
$('#helpBtn').addEventListener('click', () => $('#helpDialog').showModal());
$('#helpClose').addEventListener('click', () => $('#helpDialog').close());
$$('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));   // клик мимо окна

/** Назад на Android: закрыть то, что открыто поверх. true — нажатие обработано. */
window.octoBack = () => {
  const open = $$('dialog').find(d => d.open);
  if (open) { open.close(); return true; }
  if (!$('#ctxmenu').hidden) { $('#ctxmenu').hidden = true; return true; }
  if (ui.textEditor) { closeTextEditor(false); return true; }
  if (searchOpen()) { closeSearch(); return true; }
  if (matchMedia('(max-width: 720px)').matches && !document.body.classList.contains('no-sidebar')) {
    document.body.classList.add('no-sidebar'); return true;
  }
  if (state.tool !== 'select') { setTool('select'); return true; }
  return false;
};

/* ---------- запуск ---------- */
applyIcons();
setTheme(document.documentElement.dataset.theme || 'dark');
$('#version').textContent = 'v' + VERSION;
$('#aboutLine').textContent = `OCTO PDF Editor v${VERSION} · pdf.js, pdf-lib, шрифты Google Fonts (OFL/Apache)`;
if (matchMedia('(max-width: 720px)').matches) { document.body.classList.add('no-sidebar'); state.zoomMode = 'fit-width'; }
initSidebar();
initSearch();
initSignature();
updateUi();
syncZoomSelect();
initPlatform();

// Для отладки и автотестов
window.pdfEditor = { state, loadPdf, buildPdf: pages => makeBytes(pages), pdfTextAt, typingTarget, setZoom, scrollToPage, setTool };
