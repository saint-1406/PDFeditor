// Поиск по тексту документа. Совпадения считаются по тексту страниц (pdf.js), а на экране
// подсвечиваются по их текстовому слою через CSS Highlight API — сам слой не меняется.
import { state } from './state.js';
import { $, el } from './util.js';
import { scrollToPage, livePages } from './app.js';

const S = { q: '', matches: [], idx: -1, run: 0, texts: new WeakMap() };
const hlAll = window.Highlight ? new Highlight() : null;
const hlCur = window.Highlight ? new Highlight() : null;
if (hlAll) { CSS.highlights.set('octo-search', hlAll); CSS.highlights.set('octo-search-current', hlCur); }

// Сравнение без учёта регистра, буква в букву (длина строки не меняется: İ → i и т. п.)
function fold(s) {
  let out = '';
  for (const ch of s) {
    const l = ch.toLowerCase();
    out += l.length === ch.length ? l : ch.normalize('NFD')[0].toLowerCase();
  }
  return out;
}

async function pageText(p) {
  let t = S.texts.get(p.pdfPage);
  if (t == null) {
    const tc = await p.pdfPage.getTextContent();
    t = fold(tc.items.map(it => (it.str || '') + (it.hasEOL ? ' ' : '')).join(''));
    S.texts.set(p.pdfPage, t);
  }
  return t;
}

function count(text, q) {
  let n = 0;
  for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) n++;
  return n;
}

export const searchOpen = () => !$('#searchbar').hidden;

export function initSearch() {
  const input = $('#searchInput');
  const open = () => {
    if (!state.pdf) return;
    $('#searchbar').hidden = false;
    const sel = window.getSelection().toString().trim();
    if (sel && sel.length < 80 && !sel.includes('\n')) input.value = sel;
    input.focus(); input.select();
    if (input.value) run(input.value);
  };
  $('#searchBtn').addEventListener('click', () => (searchOpen() ? closeSearch() : open()));
  document.addEventListener('octo:search', open);
  let t = 0;
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => run(input.value), 220); });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); if (S.q !== fold(input.value.trim())) run(input.value); else step(e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
  });
  $('#searchNext').addEventListener('click', () => step(1));
  $('#searchPrev').addEventListener('click', () => step(-1));
  $('#searchClose').addEventListener('click', closeSearch);
}

export function closeSearch() {
  $('#searchbar').hidden = true;
  S.run++; S.q = ''; S.matches = []; S.idx = -1;
  hlAll?.clear(); hlCur?.clear();
  for (const p of state.allPages) p.searchRanges = null;
}

async function run(raw) {
  const q = fold(raw.trim());
  const my = ++S.run;
  S.q = q; S.matches = []; S.idx = -1;
  hlAll?.clear(); hlCur?.clear();
  for (const p of state.allPages) p.searchRanges = null;
  if (!q) { info(); return; }
  $('#searchInfo').textContent = 'Ищу…';
  const pages = livePages();
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const n = count(await pageText(p), q);
    if (my !== S.run) return;
    for (let k = 0; k < n; k++) S.matches.push({ p, k });
    if (n) decorateSearch(p);
    if (S.idx < 0 && S.matches.length) { S.idx = 0; show(); }
    if (i % 20 === 19) info(true);
  }
  info();
}

function info(partial) {
  const n = S.matches.length;
  $('#searchInfo').textContent = !S.q ? '' : n ? `${S.idx + 1} из ${n}${partial ? '…' : ''}` : 'Не найдено';
  $('#searchInput').classList.toggle('none', !!S.q && !n);
}

function step(d) {
  const n = S.matches.length;
  if (!n) return;
  S.idx = (S.idx + d + n) % n;
  show();
  info();
}

/** Текстовые узлы слоя страницы и позиции букв в общей строке (как в pageText). */
function layerIndex(p) {
  const tl = p.els?.tl;
  if (!tl) return null;
  const nodes = [];
  let text = '';
  const walk = document.createTreeWalker(tl, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n.nodeType === 3) { nodes.push({ n, at: text.length }); text += fold(n.data); }
    else if (n.nodeName === 'BR') text += ' ';
  }
  return { nodes, text };
}

function rangeAt(ix, start, end) {
  const find = pos => {
    let best = ix.nodes[0];
    for (const x of ix.nodes) { if (x.at <= pos) best = x; else break; }
    return [best.n, Math.min(pos - best.at, best.n.data.length)];
  };
  if (!ix.nodes.length) return null;
  const r = document.createRange();
  r.setStart(...find(start));
  r.setEnd(...find(end));
  return r;
}

/** Подсветка совпадений на странице, когда её текстовый слой готов. */
export function decorateSearch(p) {
  if (!S.q || !hlAll) return;
  for (const r of p.searchRanges || []) { hlAll.delete(r); hlCur.delete(r); }
  p.searchRanges = [];
  const ix = layerIndex(p);
  if (!ix) return;
  for (let i = ix.text.indexOf(S.q); i >= 0; i = ix.text.indexOf(S.q, i + S.q.length)) {
    const r = rangeAt(ix, i, i + S.q.length);
    if (r) { p.searchRanges.push(r); hlAll.add(r); }
  }
  const cur = S.matches[S.idx];
  if (cur && cur.p === p) markCurrent();
}

function markCurrent() {
  const cur = S.matches[S.idx];
  hlCur?.clear();
  const r = cur?.p.searchRanges?.[cur.k];
  if (!r) return false;
  hlCur?.add(r);
  const vr = $('#viewer').getBoundingClientRect(), rr = r.getBoundingClientRect();
  if (rr.top < vr.top + 40 || rr.bottom > vr.bottom - 40) {
    $('#viewer').scrollBy({ top: rr.top - vr.top - vr.height / 3, behavior: 'smooth' });
  }
  return true;
}

function show() {
  const cur = S.matches[S.idx];
  if (!cur) return;
  if (!markCurrent()) {
    scrollToPage(state.pages.indexOf(cur.p), false);   // слой отрисуется — decorateSearch отметит текущее
  }
}
