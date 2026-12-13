// Правка текста на странице: надписи (новый текст поверх страницы) и исправление строк самого PDF —
// поле прямо на месте строки, панель шрифта, ввод с клавиатуры в документ, удаление выделенного.
import { state, ui, HINTS } from './state.js';
import { el, measureCtx, toast, hexColor } from './util.js';
import { openDoc } from './pdfjs.js';
import { FONTS, DEFAULT_METRICS, EDIT_LH, fontMetrics, cssFont, loadFont } from './fonts.js';
import {
  tmOf, getTextModel, pdfTextAt, lookOf, editFromGroup, editsOf, editXs, caretIndex, targetXs, refineRange,
  missingChars, applyEdits,
} from './pdftext.js';
import {
  drawOverlay, select, pushHistory, hitTest, selectionRectsByPage, annotateRects, renderPage, hint, invalidateThumb,
} from './app.js';

/* ---------- надписи ---------- */
export const LH = 1.2;
const TEXT_METRICS = [0.905, 0.212];   // Arimo (как Arial)
export const textFont = (size, a = {}) => cssFont({ family: 'sans', bold: a.bold, italic: a.italic }, size);
/** Базовая линия строки i надписи — одинаково для экрана, поля ввода и файла. */
export const textBaseline = (a, i) => a.y + i * a.size * LH + ((LH - TEXT_METRICS[0] - TEXT_METRICS[1]) / 2 + TEXT_METRICS[0]) * a.size;

export function openTextEditor(p, x, y, existing) {
  loadFont('sans', false, false).catch(() => {});
  const z = state.zoom;
  const size = existing ? existing.size : state.fontSize;
  const color = existing ? existing.color : state.color;
  const ta = el('textarea', 'text-editor');
  ta.value = existing ? existing.text : '';
  ta.spellcheck = false;
  Object.assign(ta.style, { left: x * z + 'px', top: y * z + 'px', font: textFont(size * z), color, lineHeight: String(LH) });
  if (existing) { existing.editing = true; select({ page: p, annot: existing }); }
  p.els.inner.append(ta);
  ui.textEditor = { ta, p, x, y, existing, size, color };
  const autosize = () => {
    measureCtx.font = textFont(size * z);
    const lines = ta.value.split('\n');
    const w = Math.max(...lines.map(l => measureCtx.measureText(l).width));
    ta.style.width = (w + size * z) + 'px';
    ta.style.height = (lines.length * size * z * LH + 2) + 'px';
  };
  autosize();
  ta.addEventListener('input', autosize);
  ta.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeTextEditor(false); }
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); closeTextEditor(true); }
  });
  ta.addEventListener('blur', () => closeTextEditor(true));
  drawOverlay(p);
  hint('Новая надпись: Ctrl+Enter или клик мимо — готово, Esc — отмена. Enter — новая строка.');
  ta.focus();
  setTimeout(() => { if (ui.textEditor?.ta === ta) ta.focus(); }, 0);
}

export function closeTextEditor(commit) {
  if (!ui.textEditor) return;
  const te = ui.textEditor;
  ui.textEditor = null;
  te.ta.remove();
  te.panel?.remove();
  if (te.kind === 'pdf') {
    te.done(commit ? te.ta.value.replace(/[\r\n]+/g, ' ') : null);
    drawOverlay(te.p);
    return;
  }
  const text = te.ta.value.replace(/\s+$/, '');
  if (te.existing) {
    te.existing.editing = false;
    if (commit && text !== te.existing.text) {
      pushHistory();
      if (text) te.existing.text = text;
      else { te.p.annots.splice(te.p.annots.indexOf(te.existing), 1); select(null); }
    }
  } else if (commit && text) {
    pushHistory();
    te.p.annots.push({ type: 'text', x: te.x, y: te.y, text, size: te.size, color: te.color });
  }
  drawOverlay(te.p);
  hint(HINTS[state.tool] || '');
}

/* ---------- строки документа ---------- */
export function updateTextHover(p, pt) {
  if (!tmOf(p)) { getTextModel(p); return; }
  const a = hitTest(p, pt);
  const t = a && a.type === 'text' ? null : pdfTextAt(p, pt);
  const key = t ? p.uid + t.key : null;
  if (state.hoverKey === key) return;
  const prev = state.hover?.page;
  state.hoverKey = key;
  state.hover = t ? { page: p, box: t.box } : null;
  if (t) { const l = lookOf(t.edit || t.group); loadFont(l.family, l.bold, l.italic).catch(() => {}); }   // заранее
  if (prev && prev !== p) drawOverlay(prev);
  drawOverlay(p);
}

export function clearHover() {
  const prev = state.hover?.page;
  state.hover = null; state.hoverKey = null;
  if (prev) drawOverlay(prev);
}

export async function handleTextClick(p, pt, annot) {
  if (annot && annot.type === 'text') { openTextEditor(p, annot.x, annot.y, annot); return; }
  await getTextModel(p);
  const t = pdfTextAt(p, pt, 1);
  if (t) openPdfTextEditor(p, t, { caretX: pt.x });
  else openTextEditor(p, pt.x, pt.y, null);
}

export async function openPdfTextEditor(p, target, init = {}) {
  const base = target.edit || editFromGroup(p, target.group);
  const st = { docFont: base.docFont ?? null, family: base.family, bold: base.bold, italic: base.italic,
               sizeV: base.sizeV, fill: [...base.fill] };
  hint('Загрузка шрифта…');
  try { const l = lookOf(st); await loadFont(l.family, l.bold, l.italic); }
  catch (e) { toast('Не удалось загрузить шрифт для правки текста.', 'error'); hint(HINTS.text); return; }
  hint('Правка строки: Enter — готово, Esc — отмена. Шрифт, размер и цвет — на панели над строкой.');
  if (ui.textEditor) closeTextEditor(true);
  clearHover();
  const z = state.zoom;
  const ta = el('textarea', 'text-editor pdf-text');
  ta.value = init.value ?? base.text;
  const caret = init.caret ?? (init.caretX != null
    ? Array.from(ta.value).slice(0, caretIndex(targetXs(target), init.caretX)).join('').length
    : ta.value.length);
  state.caret = null;
  ta.spellcheck = false;
  ta.rows = 1;
  ta.setAttribute('autocapitalize', 'off');
  const minW = (target.box.w + 2) * z;
  const panel = buildFontPanel(p, st);
  const layout = () => {
    const look = lookOf(st), px = st.sizeV * z;
    const [A, D] = fontMetrics[look.family] || DEFAULT_METRICS;
    const top = (base.baseline - ((EDIT_LH - (A + D)) / 2 + A) * st.sizeV) * z;
    Object.assign(ta.style, { left: (base.x0 - 1) * z + 'px', top: top + 'px', font: cssFont(look, px),
                              lineHeight: String(EDIT_LH), color: `rgb(${st.fill.join(',')})`, paddingLeft: z + 'px' });
    measureCtx.font = cssFont(look, px);
    const width = Math.max(minW, measureCtx.measureText(ta.value).width + px * 0.6);
    ta.style.width = width + 'px';
    ta.style.height = px * EDIT_LH + 'px';
    // панель над строкой, не вылезая за правый край страницы
    const pw = panel.el.offsetWidth || 420, pageW = p.baseW * z;
    const left = Math.max(0, Math.min((base.x0 - 1) * z, pageW - pw));
    const above = top - (panel.el.offsetHeight || 38) - 6;
    Object.assign(panel.el.style, { left: left + 'px', top: (above >= 0 ? above : top + px * EDIT_LH + 6) + 'px' });
    panel.sync(ta.value);
  };
  panel.onChange = async refocus => {
    const l = lookOf(st);
    await loadFont(l.family, l.bold, l.italic).catch(() => {});
    layout();
    if (refocus) ta.focus();
  };
  ta.addEventListener('input', layout);
  ta.addEventListener('paste', e => {   // строка одна: переводы строк из буфера превращаем в пробелы
    const text = e.clipboardData?.getData('text/plain');
    if (text == null) return;
    e.preventDefault();
    ta.setRangeText(text.replace(/\s*[\r\n]+\s*/g, ' '), ta.selectionStart, ta.selectionEnd, 'end');
    layout();
  });
  ta.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeTextEditor(false); }
    else if (e.key === 'Enter') { e.preventDefault(); closeTextEditor(true); }
  });
  ta.addEventListener('blur', e => { if (!panel.el.contains(e.relatedTarget)) closeTextEditor(true); });
  panel.el.addEventListener('focusout', e => {
    if (e.relatedTarget !== ta && !panel.el.contains(e.relatedTarget)) closeTextEditor(true);
  });
  p.els.inner.append(ta, panel.el);
  layout();
  layout();   // второй раз — когда известен размер панели
  ui.textEditor = {
    kind: 'pdf', ta, p, panel: panel.el,
    done: text => {
      if (text === null) return;
      const same = text === base.text && st.docFont === (base.docFont ?? null) && st.family === base.family &&
                   st.bold === base.bold && st.italic === base.italic && Math.abs(st.sizeV - base.sizeV) < 1e-6 &&
                   st.fill.join() === base.fill.join();
      if (same) { hint(HINTS[state.tool]); return; }
      pushHistory();
      const props = { text, docFont: st.docFont, family: st.family, bold: st.bold, italic: st.italic,
                      sizeV: st.sizeV, sizeU: base.sizeU * st.sizeV / base.sizeV, fill: st.fill };
      if (target.edit) Object.assign(target.edit, props);
      else state.edits.push({ ...base, ...props });
      rebuildWorking(new Set([p.index]));
    },
  };
  ta.focus();
  ta.setSelectionRange(caret, caret);
  drawOverlay(p);
}

// Панель над редактируемой строкой: шрифт, размер, жирный/курсив, цвет.
function buildFontPanel(p, st) {
  const box = el('div', 'font-panel');
  const sel = el('select');
  sel.title = 'Шрифт';
  const docFonts = [...new Set((tmOf(p)?.runs || []).map(r => r.fontId))].filter(id => {
    const info = id && state.fontInfo.get(id);
    return info && info.codeBytes && info.res.get(p.index);
  });
  if (docFonts.length) {
    const g = el('optgroup'); g.label = 'Шрифты этого документа';
    for (const id of docFonts) { const o = el('option'); o.value = 'doc:' + id; o.textContent = state.fontInfo.get(id).name; g.append(o); }
    sel.append(g);
  }
  const g2 = el('optgroup'); g2.label = 'Другие шрифты';
  for (const [k, f] of Object.entries(FONTS)) { const o = el('option'); o.value = 'sub:' + k; o.textContent = f[3]; g2.append(o); }
  sel.append(g2);
  const size = el('input'); size.type = 'number'; size.min = 1; size.max = 300; size.step = 0.5; size.title = 'Размер, pt';
  const bBtn = el('button'); bBtn.textContent = 'B'; bBtn.title = 'Жирный'; bBtn.style.fontWeight = '700';
  const iBtn = el('button'); iBtn.textContent = 'I'; iBtn.title = 'Курсив'; iBtn.style.fontStyle = 'italic';
  const color = el('input'); color.type = 'color'; color.title = 'Цвет текста';
  const warn = el('span', 'warn');
  box.append(sel, size, bBtn, iBtn, color, warn);

  const api = { el: box, onChange: () => {} };
  api.sync = text => {
    sel.value = st.docFont ? 'doc:' + st.docFont : 'sub:' + st.family;
    if (document.activeElement !== size) size.value = String(+st.sizeV.toFixed(1));
    if (document.activeElement !== color) color.value = hexColor(st.fill);
    bBtn.disabled = iBtn.disabled = !!st.docFont;
    bBtn.title = st.docFont ? 'Для шрифта документа выберите его жирный вариант в списке' : 'Жирный';
    bBtn.classList.toggle('on', !st.docFont && st.bold);
    iBtn.classList.toggle('on', !st.docFont && st.italic);
    const miss = st.docFont ? missingChars(st.docFont, text) : [];
    warn.textContent = miss.length ? `В шрифте документа нет: ${miss.join(' ')} — строка будет записана похожим шрифтом` : '';
  };
  sel.addEventListener('change', () => {
    const [kind, v] = [sel.value.slice(0, 3), sel.value.slice(4)];
    if (kind === 'doc') st.docFont = v;
    else {
      if (st.docFont) { const l = lookOf(st); st.bold = l.bold; st.italic = l.italic; }
      st.docFont = null;
      st.family = v;
    }
    api.onChange(true);
  });
  size.addEventListener('input', () => { const v = parseFloat(size.value); if (v > 0 && v <= 300) { st.sizeV = v; api.onChange(false); } });
  for (const [btn, key] of [[bBtn, 'bold'], [iBtn, 'italic']]) {
    btn.addEventListener('mousedown', e => e.preventDefault());
    btn.addEventListener('click', () => { st[key] = !st[key]; api.onChange(true); });
  }
  color.addEventListener('input', () => { st.fill = [1, 3, 5].map(k => parseInt(color.value.slice(k, k + 2), 16)); api.onChange(false); });
  box.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeTextEditor(false); }
    else if (e.key === 'Enter') { e.preventDefault(); closeTextEditor(true); }
  });
  box.addEventListener('pointerdown', e => e.stopPropagation());
  return api;
}

/* ---------- ввод прямо в документ в режиме «Выбор» ---------- */
export function setCaret(p, pt) {
  const prev = state.caret?.p;
  state.caret = p ? { p, pt } : null;
  if (prev && prev !== p) drawOverlay(prev);
  if (p) { drawOverlay(p); getTextModel(p).then(() => drawOverlay(p)); }
}
export function caretTarget() {
  const c = state.caret;
  return c && tmOf(c.p) ? pdfTextAt(c.p, c.pt, 3) : null;
}
export function typingTarget() {
  const byPage = selectionRectsByPage();
  if (byPage) {
    const [p, rects] = byPage.entries().next().value, r = rects[0];
    return { p, rects, pt: { x: r.x + r.w / 2, y: r.y + r.h / 2 }, selText: window.getSelection().toString() };
  }
  if (caretTarget()) return { p: state.caret.p, rects: null, pt: state.caret.pt };
  return null;
}

export async function typeIntoDocument(insert, del) {
  if (ui.typing) { ui.typing.buf += insert; return; }
  const tt = typingTarget();
  if (!tt) return;
  ui.typing = { buf: insert };
  try {
    const { p, rects, pt, selText } = tt;
    await getTextModel(p);
    const t = pdfTextAt(p, pt, 3);
    if (!t) return;
    const base = t.edit || t.group;
    { const l = lookOf(base); await loadFont(l.family, l.bold, l.italic).catch(() => {}); }
    const xs = targetXs(t), chars = Array.from(base.text);
    let start = -1, end = -1;
    if (rects) {
      const top = base.baseline - base.asc * base.sizeV, bottom = base.baseline - base.desc * base.sizeV;
      chars.forEach((_, i) => {
        const cx = (xs[i] + xs[i + 1]) / 2;
        if (rects.some(r => cx >= r.x && cx <= r.x + r.w && Math.min(bottom, r.y + r.h) - Math.max(top, r.y) > (bottom - top) * 0.3)) {
          if (start < 0) start = i;
          end = i + 1;
        }
      });
    }
    if (start >= 0) [start, end] = refineRange(base.text, start, end, selText);
    if (start < 0) {
      start = end = caretIndex(xs, pt.x);
      if (del === 'back') start = Math.max(0, start - 1);
      if (del === 'fwd') end = Math.min(chars.length, end + 1);
    }
    window.getSelection().removeAllRanges();
    const before = chars.slice(0, start).join('') + ui.typing.buf;
    ui.typing = null;
    await openPdfTextEditor(p, t, { value: before + chars.slice(end).join(''), caret: before.length });
  } finally {
    ui.typing = null;
  }
}

document.addEventListener('paste', e => {
  if (e.target.closest?.('input, textarea, [contenteditable]') || !state.pdf || state.tool !== 'select') return;
  const text = (e.clipboardData?.getData('text/plain') || '').replace(/\s*[\r\n]+\s*/g, ' ');
  if (!text || !typingTarget()) return;
  e.preventDefault();
  typeIntoDocument(text);
});
document.addEventListener('selectionchange', () => { if (state.caret) drawOverlay(state.caret.p); });

/* ---------- рабочая версия файла ---------- */
let rebuildSeq = 0;
export const cancelRebuild = () => { rebuildSeq++; };
export function rebuildWorking(changed) {
  const seq = ++rebuildSeq;
  hint('Применяю правку текста…');
  state.rebuilding = (async () => {
    try {
      const bytes = state.edits.length ? await applyEdits() : state.origBytes;
      if (seq !== rebuildSeq) return;
      const pdf = await openDoc(bytes);
      if (seq !== rebuildSeq) { pdf.destroy(); return; }
      const old = state.pdf;
      state.bytes = bytes;
      state.pdf = pdf;
      for (const p of state.allPages) {
        if (p.src !== 0) continue;
        p.pdfPage = await pdf.getPage(p.index + 1);
        if (changed.has(p.index) || p.renderTask) {
          p.renderedKey = null;
          invalidateThumb(p);
          if (p.visible) renderPage(p);
        }
      }
      if (old && old !== state.origPdf) old.destroy();
      hint('Готово. ' + HINTS[state.tool]);
    } catch (e) {
      console.error(e);
      toast('Не удалось применить правку текста: ' + e.message, 'error');
    }
  })();
  return state.rebuilding;
}

export function editSignature() {
  const m = new Map();
  for (const e of state.edits) m.set(e.page, (m.get(e.page) || '') + JSON.stringify([e.key, e.text, e.docFont, e.family, e.bold, e.italic, e.sizeV, e.fill]));
  return m;
}

// Delete при выделенном тексте документа: убираем выделенные символы из строк по-настоящему.
export async function deleteSelectedText() {
  const byPage = selectionRectsByPage();
  if (!byPage) return;
  const selText = window.getSelection().toString();
  window.getSelection().removeAllRanges();
  const changes = [];
  for (const [p, rects] of byPage) {
    await getTextModel(p);
    const tm = tmOf(p);
    if (!tm) continue;
    const edits = editsOf(p), edited = new Set(edits.map(e => e.key));
    const items = [
      ...edits.map(e => ({ edit: e, base: e, xs: editXs(e) })),
      ...tm.groups.filter(g => !edited.has(g.key)).map(g => ({ group: g, base: g, xs: g.xs })),
    ];
    for (const it of items) {
      const b = it.base, top = b.baseline - b.asc * b.sizeV, bottom = b.baseline - b.desc * b.sizeV;
      const chars = Array.from(b.text);
      let start = -1, end = -1;
      chars.forEach((ch, i) => {
        const cx = (it.xs[i] + it.xs[i + 1]) / 2;
        if (rects.some(r => cx >= r.x && cx <= r.x + r.w &&
                            Math.min(bottom, r.y + r.h) - Math.max(top, r.y) > (bottom - top) * 0.3)) {
          if (start < 0) start = i;
          end = i + 1;
        }
      });
      if (start < 0) continue;
      [start, end] = refineRange(b.text, start, end, selText);
      const text = (chars.slice(0, start).join('') + chars.slice(end).join('')).replace(/ {2,}/g, ' ').trim();
      changes.push({ p, it, text });
    }
  }
  if (!changes.length) {   // текст не удалось разобрать — закрываем белым
    annotateRects(byPage, 'whiteout');
    return;
  }
  pushHistory();
  for (const { p, it, text } of changes) {
    if (it.edit) it.edit.text = text;
    else state.edits.push({ ...editFromGroup(p, it.group), text });
  }
  rebuildWorking(new Set(changes.map(c => c.p.index)));
}
