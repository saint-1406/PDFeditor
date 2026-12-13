// Текст самого PDF: где какая строка нарисована, каким шрифтом и каким оператором в потоке страницы;
// сборка рабочей версии файла с исправленными строками.
import { state } from './state.js';
import { pdfjsLib } from './pdfjs.js';
import { FONTS, cssFont, embedFont } from './fonts.js';
import { measureCtx, mul, applyM, concatBytes, enc } from './util.js';

const EMPTY_MODEL = { ok: false, runs: [], groups: [], tokOps: [], content: new Uint8Array() };
/** Страница исходного документа, на которой хранится разбор текста (у копий страницы он общий). */
const canon = p => (p && p.src === 0 ? state.mainPages[p.index] : null);
export const tmOf = p => canon(p)?.tm ?? null;

// Находит в потоке содержимого страницы операторы вывода текста (Tj, TJ, ', ") с их операндами,
// а заодно запоминает, каким шрифтом (/F1 …) они выводятся и сколько байт в их строках.
export function scanTextOps(b) {
  const n = b.length, ops = [];
  const ws = c => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
  const delim = c => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
  const strLen = (s, e) => {
    if (b[s] === 60) { let d = 0; for (let k = s + 1; k < e - 1; k++) if (!ws(b[k])) d++; return Math.ceil(d / 2); }
    let len = 0;
    for (let k = s + 1; k < e - 1; k++) {
      if (b[k] !== 92) { len++; continue; }
      const c = b[++k];
      if (c >= 48 && c <= 55) { let m = 1; while (m < 3 && b[k + 1] >= 48 && b[k + 1] <= 55) { k++; m++; } len++; }
      else if (c === 13) { if (b[k + 1] === 10) k++; }
      else if (c !== 10) len++;
    }
    return len;
  };
  let i = 0, opStart = -1, opnds = [], font = null;
  const fontStack = [];
  while (i < n) {
    const c = b[i];
    if (ws(c)) { i++; continue; }
    if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; }
    const s = i;
    let kind = '';
    if (c === 40) {
      let depth = 1; i++;
      while (i < n && depth) { const d = b[i]; if (d === 92) i++; else if (d === 40) depth++; else if (d === 41) depth--; i++; }
      kind = 'str';
    } else if (c === 60) {
      if (b[i + 1] === 60) i += 2; else { while (i < n && b[i] !== 62) i++; i++; kind = 'str'; }
    } else if (c === 62) {
      i += b[i + 1] === 62 ? 2 : 1;
    } else if (c === 91 || c === 93 || c === 123 || c === 125) {
      i++;
    } else if (c === 47) {
      i++; while (i < n && !ws(b[i]) && !delim(b[i])) i++;
      kind = 'name';
    } else {
      while (i < n && !ws(b[i]) && !delim(b[i])) i++;
      if (i === s) { i++; continue; }
      const tok = String.fromCharCode(...b.subarray(s, Math.min(i, s + 16)));
      if (!/^[-+.\d]/.test(tok) && tok !== 'true' && tok !== 'false' && tok !== 'null') {
        if (tok === 'Tj' || tok === 'TJ' || tok === "'" || tok === '"') {
          ops.push({ start: opStart < 0 ? s : opStart, end: i, op: tok, font,
                     strLen: opnds.filter(o => o.kind === 'str').reduce((a, o) => a + strLen(o.s, o.e), 0) });
        } else if (tok === 'Tf') {
          const nm = opnds.find(o => o.kind === 'name');
          if (nm) font = String.fromCharCode(...b.subarray(nm.s, nm.e));
        } else if (tok === 'q') {
          fontStack.push(font);
        } else if (tok === 'Q') {
          if (fontStack.length) font = fontStack.pop();
        } else if (tok === 'ID') {   // двоичные данные встроенной картинки — пропускаем до EI
          i++;
          while (i < n - 2 && !(ws(b[i]) && b[i + 1] === 69 && b[i + 2] === 73 && (i + 3 >= n || ws(b[i + 3]) || delim(b[i + 3])))) i++;
          i += 3;
        }
        opStart = -1;
        opnds = [];
        continue;
      }
    }
    opnds.push({ s, e: i, kind });
    if (opStart < 0) opStart = s;
  }
  return ops;
}

export function origLibDoc() {
  return state.origLib ??= window.PDFLib.PDFDocument.load(state.origBytes, { ignoreEncryption: true });
}

export function pageContentBytes(doc, page) {
  const { PDFArray, PDFRawStream, decodePDFRawStream } = window.PDFLib;
  const c = page.node.Contents();
  if (!c) return new Uint8Array();
  const list = c instanceof PDFArray ? c.asArray().map(r => doc.context.lookup(r)) : [c];
  return concatBytes(list.map(s => s instanceof PDFRawStream ? decodePDFRawStream(s).decode()
                                                             : (s?.getUnencodedContents?.() ?? new Uint8Array())), 10);
}

export function fontStyle(font) {
  const name = (font?.name || '').replace(/^[A-Z]{6}\+/, '');
  // Сначала смотрим на имя шрифта, подсказка pdf.js (fallbackName) часто неточна.
  const family =
      /calibri|carlito/i.test(name) ? 'calibri'
    : /cambria|caladea/i.test(name) ? 'cambria'
    : /roboto/i.test(name) ? 'roboto'
    : /open ?sans/i.test(name) ? 'opensans'
    : /montserrat/i.test(name) ? 'montserrat'
    : /(^|[^a-z])lato/i.test(name) ? 'lato'
    : /noto ?serif/i.test(name) ? 'notoserif'
    : /noto ?sans/i.test(name) ? 'notosans'
    : /pt ?sans|ptsans/i.test(name) ? 'ptsans'
    : /pt ?serif|ptserif/i.test(name) ? 'ptserif'
    : /mono|courier|consol|menlo|cousine|cmtt|typewriter|lucidaconsole/i.test(name) ? 'mono'
    : /sans|arial|helvetica|verdana|tahoma|segoe|arimo|cmss|nimbussan|inter|ubuntu/i.test(name) ? 'sans'
    : /times|serif|roman|rom|georgia|garamond|palatino|book|minion|tinos|libertin|^cm|nimbusrom|charter|baskerville/i.test(name) ? 'serif'
    : font?.fallbackName === 'monospace' ? 'mono' : font?.fallbackName === 'serif' ? 'serif' : 'sans';
  return {
    family,
    bold: !!(font?.bold || font?.black) || /bold|black|heavy|semibold|demi|medi|cmbx/i.test(name),
    italic: !!font?.italic || /italic|ital|oblique|slant|cmti/i.test(name),
  };
}

// Сведения о шрифтах документа: какой код у какой буквы, ширины, имя ресурса на странице.
function fontInfoFor(id, font) {
  if (!state.fontInfo.has(id)) {
    state.fontInfo.set(id, { name: (font?.name || id).replace(/^[A-Z]{6}\+/, ''), ...fontStyle(font),
                             map: new Map(), codeBytes: null, res: new Map() });
  }
  return state.fontInfo.get(id);
}

export function getTextModel(p) {
  const c = canon(p);
  if (!c) return Promise.resolve(EMPTY_MODEL);
  return c.tmPromise ??= buildTextModel(c)
    .then(m => (c.tm = m))
    .catch(e => { console.error(e); return (c.tm = EMPTY_MODEL); });
}

// Разбирает страницу: где какой текст нарисован, каким шрифтом и каким оператором в потоке страницы.
async function buildTextModel(p) {
  const page = p.origPage, O = pdfjsLib.OPS;
  const [ol, lib] = await Promise.all([
    page.getOperatorList({ annotationMode: pdfjsLib.AnnotationMode.DISABLE }), origLibDoc()]);
  const content = pageContentBytes(lib, lib.getPage(p.index));
  const tokOps = scanTextOps(content);
  const vp = page.getViewport({ scale: 1 });
  const V = (x, y) => vp.convertToViewportPoint(x, y);
  const fonts = new Map();
  const getFont = id => {
    if (!fonts.has(id)) { let f = null; try { if (page.commonObjs.has(id)) f = page.commonObjs.get(id); } catch {} fonts.set(id, f); }
    return fonts.get(id);
  };
  let ctm = [1, 0, 0, 1, 0, 0];
  let ts = { font: null, size: 0, cs: 0, ws: 0, hs: 1, lead: 0, rise: 0, tm: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lx: 0, ly: 0, fill: [0, 0, 0] };
  const stack = [], runs = [];
  let form = 0;
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i], a = ol.argsArray[i];
    if (fn === O.paintFormXObjectBegin) { form++; continue; }
    if (fn === O.paintFormXObjectEnd) { form--; continue; }
    if (form > 0) continue;
    switch (fn) {
      case O.save: stack.push({ ctm, ts: { ...ts } }); break;
      case O.restore: if (stack.length) ({ ctm, ts } = stack.pop()); break;
      case O.transform: ctm = mul(a, ctm); break;
      case O.beginText: ts.tm = [1, 0, 0, 1, 0, 0]; ts.x = ts.y = ts.lx = ts.ly = 0; break;
      case O.setFont: ts.font = a[0]; ts.size = a[1]; break;
      case O.setCharSpacing: ts.cs = a[0]; break;
      case O.setWordSpacing: ts.ws = a[0]; break;
      case O.setHScale: ts.hs = a[0] / 100; break;
      case O.setLeading: ts.lead = -a[0]; break;
      case O.setTextRise: ts.rise = a[0]; break;
      case O.setLeadingMoveText: ts.lead = a[1]; // fallthrough
      case O.moveText: ts.lx += a[0]; ts.ly += a[1]; ts.x = ts.lx; ts.y = ts.ly; break;
      case O.nextLine: ts.ly += ts.lead; ts.x = ts.lx; ts.y = ts.ly; break;
      case O.setTextMatrix: ts.tm = (a.length >= 6 ? Array.from(a) : Array.from(a[0])).slice(0, 6); ts.x = ts.y = ts.lx = ts.ly = 0; break;
      case O.setFillRGBColor:
        ts.fill = typeof a[0] === 'string'
          ? [1, 3, 5].map(k => parseInt(a[0].slice(k, k + 2), 16)) : [a[0], a[1], a[2]];
        break;
      case O.showText: {
        const font = getFont(ts.font), fm = font?.fontMatrix?.[0] ?? 0.001, size = Math.abs(ts.size);
        let adv = 0, str = '', nG = 0;
        const us = [], info = ts.font ? fontInfoFor(ts.font, font) : null;
        for (const g of a[0] || []) {
          if (typeof g === 'number') {
            if (-g > 150 && str && !str.endsWith(' ')) { us.push(adv); str += ' '; }
            adv -= g * size / 1000;
            continue;
          }
          if (!g) continue;
          nG++;
          const u = g.unicode || '';
          if (info && u && u !== '\u0000' && Array.from(u).length === 1 && !info.map.has(u)) {
            info.map.set(u, { code: g.originalCharCode, w: (g.width ?? 0) * fm * 1000 });
          }
          for (const ch of u) { us.push(adv); str += ch; }
          adv += (g.width ?? 0) * size * fm + (g.isSpace ? ts.ws : 0) + ts.cs;
        }
        us.push(adv);
        const trm = mul(ts.tm, ctm);
        const U = u => applyM(trm, ts.x + u * ts.hs, ts.y + ts.rise);
        const S = V(...U(0)), D = V(...U(size || 1)), Up = V(...applyM(trm, ts.x, ts.y + ts.rise + (size || 1)));
        const dx = D[0] - S[0], dy = D[1] - S[1];
        const [ux, uy] = U(0);
        runs.push({
          op: runs.length, str, xs: us.map(u => V(...U(u))[0]), x0: S[0], x1: V(...U(adv))[0], baseline: S[1],
          sizeV: Math.hypot(Up[0] - S[0], Up[1] - S[1]), sizeU: size * Math.hypot(trm[2], trm[3]),
          userX: ux, userY: uy, angle: Math.atan2(trm[1], trm[0]) * 180 / Math.PI,
          adv, size: ts.size, cs: ts.cs, ws: ts.ws, fill: [...ts.fill], fontId: ts.font, nG,
          asc: font?.ascent > 0.5 ? font.ascent : 0.9, desc: font?.descent < 0 ? font.descent : -0.22,
          editable: dx > 0 && Math.abs(dy) < 0.02 * dx && Up[1] < S[1] && !font?.vertical && size > 0,
          ...fontStyle(font),
        });
        ts.x += adv * ts.hs;
        break;
      }
    }
  }
  const ok = tokOps.length === runs.length;
  if (!ok) console.warn(`Страница ${p.index + 1}: не удалось сопоставить текст с потоком страницы (${tokOps.length} ≠ ${runs.length})`);
  if (ok) {
    runs.forEach((r, i) => {
      const info = r.fontId && state.fontInfo.get(r.fontId), t = tokOps[i];
      if (!info || !t.font) return;
      if (!info.res.has(p.index)) info.res.set(p.index, t.font);
      if (info.codeBytes == null && r.nG > 0 && t.strLen > 0) {
        const ratio = t.strLen / r.nG;
        if (ratio === 1 || ratio === 2) info.codeBytes = ratio;
      }
    });
  }

  // Склеиваем соседние куски одного шрифта на одной строке в редактируемые строки.
  // Chrome/Edge при печати в PDF раскладывают «Ü», «Ö», «İ» на букву + надстрочный знак без кода символа;
  // такой знак (\u0000) склеиваем с предыдущей буквой обратно.
  const ACCENT = { U: 'Ü', O: 'Ö', A: 'Ä', I: 'İ', u: 'ü', o: 'ö', a: 'ä' };
  const pushRun = (g, r) => {
    Array.from(r.str).forEach((ch, i) => {
      const k = g.chars.length - 1;
      if (ch === '\u0000') { if (k >= 0) g.chars[k] = ACCENT[g.chars[k]] || g.chars[k]; return; }
      if (/\p{M}/u.test(ch) && k >= 0) { g.chars[k] = (g.chars[k] + ch).normalize('NFC'); return; }
      g.chars.push(ch); g.xs.push(r.xs[i]);
    });
    g.runs.push(r);
    g.x1 = Math.max(g.x1, r.x1);
  };
  const groups = [];
  let g = null;
  for (const r of runs) {
    if (!ok || !r.editable || !r.str) { g = null; continue; }
    const last = g?.runs.at(-1);
    const gap = g ? r.x0 - g.x1 : 0;
    if (last && r.fontId === last.fontId && Math.abs(r.sizeV - last.sizeV) < 0.05 * r.sizeV &&
        Math.abs(r.baseline - last.baseline) < 0.15 * r.sizeV && gap > -0.3 * r.sizeV && gap < 1.2 * r.sizeV &&
        r.fill.join() === last.fill.join()) {
      if (gap > 0.15 * r.sizeV && g.chars.at(-1) !== ' ' && !r.str.startsWith(' ')) { g.chars.push(' '); g.xs.push(g.x1); }
      pushRun(g, r);
    } else {
      g = { key: r.op, fontId: r.fontId, runs: [], chars: [], xs: [], x0: r.x0, x1: r.x1, baseline: r.baseline, sizeV: r.sizeV,
            asc: r.asc, desc: r.desc, family: r.family, bold: r.bold, italic: r.italic, fill: r.fill };
      pushRun(g, r);
      groups.push(g);
    }
  }
  for (const x of groups) { x.xs.push(x.x1); x.text = x.chars.join(''); delete x.chars; }
  return { ok, runs, groups: groups.filter(x => x.text.trim()), tokOps, content };
}

export const editsOf = p => (p.src === 0 ? state.edits.filter(e => e.page === p.index) : []);
export const lineBox = (e, w) => ({ x: e.x0, y: e.baseline - e.asc * e.sizeV, w, h: (e.asc - e.desc) * e.sizeV });

// Можно ли записать текст исходным шрифтом документа (все буквы есть в его наборе).
export function docFontOk(fontId, text, page) {
  const info = state.fontInfo.get(fontId);
  if (!info || !info.codeBytes || !info.res.get(page)) return false;
  return Array.from(text).every(ch => ch === ' ' || info.map.has(ch));
}
export function missingChars(fontId, text) {
  const info = state.fontInfo.get(fontId);
  return [...new Set(Array.from(text).filter(ch => ch !== ' ' && !info?.map.has(ch)))];
}
export const usesDocFont = e => !!e.docFont && docFontOk(e.docFont, e.text, e.page);
// Как выглядит строка: для шрифта документа — его ближайший аналог из списка.
export function lookOf(e) {
  const info = e.docFont && state.fontInfo.get(e.docFont);
  return info ? { family: info.family, bold: info.bold, italic: info.italic } : { family: e.family, bold: e.bold, italic: e.italic };
}
export function editXs(e) {
  const xs = [e.x0];
  if (usesDocFont(e)) {
    const info = state.fontInfo.get(e.docFont);
    let x = e.x0;
    for (const ch of Array.from(e.text)) { x += (info.map.get(ch)?.w ?? 250) * e.sizeV / 1000; xs.push(x); }
    return xs;
  }
  measureCtx.font = cssFont(lookOf(e), e.sizeV);
  let s = '';
  for (const ch of Array.from(e.text)) { s += ch; xs.push(e.x0 + measureCtx.measureText(s).width); }
  return xs;
}
export function editWidth(e) { return e.text ? editXs(e).at(-1) - e.x0 : 0; }

export const editFromGroup = (p, g) => {
  const r = g.runs[0];
  return { page: p.index, key: g.key, ops: g.runs.map(x => x.op), text: g.text, orig: g.text,
           userX: r.userX, userY: r.userY, angle: r.angle, sizeU: r.sizeU, sizeV: g.sizeV, x0: g.x0, baseline: g.baseline,
           asc: g.asc, desc: g.desc, family: g.family, bold: g.bold, italic: g.italic, fill: g.fill,
           docFont: g.fontId && docFontOk(g.fontId, g.text, p.index) ? g.fontId : null };
};

// Какая строка текста документа под курсором (уже исправленные строки — в приоритете).
export function pdfTextAt(p, pt, slackEm = 0) {
  const tm = tmOf(p);
  if (!tm) return null;
  const tol = 2 / state.zoom;
  const inside = b => pt.x >= b.x - tol - b.h * slackEm * 0.3 && pt.x <= b.x + b.w + tol + b.h * slackEm &&
                      pt.y >= b.y - tol && pt.y <= b.y + b.h + tol;
  const edits = editsOf(p);
  for (const e of edits) {
    const b = lineBox(e, editWidth(e));
    if (b.w > 0 && inside(b)) return { edit: e, box: b, key: 'e' + e.key };
  }
  const edited = new Set(edits.map(e => e.key));
  let best = null;
  for (const g of tm.groups) {
    if (edited.has(g.key)) continue;
    const b = lineBox(g, g.x1 - g.x0);
    if (inside(b)) {
      const d = Math.abs(pt.y - g.baseline);
      if (!best || d < best.d) best = { group: g, box: b, key: 'g' + g.key, d };
    }
  }
  return best;
}

export const caretIndex = (xs, x) => {
  let best = 0;
  for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i;
  return best;
};
export const targetXs = t => t.edit ? editXs(t.edit) : t.group.xs;

// Невидимый текстовый слой pdf.js стоит над буквами лишь приблизительно, поэтому диапазон,
// найденный по геометрии, уточняем по самому выделенному тексту (берём ближайшее точное совпадение).
export function refineRange(text, start, end, selText) {
  if (!selText) return [start, end];
  let best = null;
  for (const piece of selText.split(/\r?\n/).map(x => x.trim()).filter(Boolean)) {
    for (let idx = text.indexOf(piece); idx >= 0; idx = text.indexOf(piece, idx + 1)) {
      const s0 = Array.from(text.slice(0, idx)).length, e0 = s0 + Array.from(piece).length;
      const d = Math.abs(s0 - start) + Math.abs(e0 - end);
      if (d <= 4 && (!best || d < best.d)) best = { s0, e0, d };
    }
  }
  return best ? [best.s0, best.e0] : [start, end];
}

// Строка, записанная исходным шрифтом документа: коды букв берём из того, как этот шрифт уже используется.
export function docFontBlock(e) {
  const info = state.fontInfo.get(e.docFont), res = info.res.get(e.page);
  const items = [];
  let hx = '';
  for (const ch of Array.from(e.text)) {
    const m = info.map.get(ch);
    if (m) hx += m.code.toString(16).padStart(info.codeBytes * 2, '0');
    else { if (hx) { items.push(`<${hx}>`); hx = ''; } items.push('-250'); }   // пробел без своего знака
  }
  if (hx) items.push(`<${hx}>`);
  const a = e.angle * Math.PI / 180, f = v => String(Math.round(v * 10000) / 10000);
  const [r, g, b] = e.fill.map(v => f(v / 255));
  return `q BT ${res} ${f(e.sizeU)} Tf ${r} ${g} ${b} rg 0 Tr ${f(Math.cos(a))} ${f(Math.sin(a))} ${f(-Math.sin(a))} ` +
         `${f(Math.cos(a))} ${f(e.userX)} ${f(e.userY)} Tm [${items.join(' ')}] TJ ET Q\n`;
}

// Собирает рабочую версию PDF: исходный файл + все правки текста.
export async function applyEdits() {
  const { PDFDocument, PDFName, degrees, rgb } = window.PDFLib;
  const doc = await PDFDocument.load(state.origBytes, { ignoreEncryption: true });
  doc.registerFontkit(window.fontkit);
  const embedded = new Map(), byPage = new Map();
  for (const e of state.edits) { if (!byPage.has(e.page)) byPage.set(e.page, []); byPage.get(e.page).push(e); }
  for (const [pi, list] of byPage) {
    const m = await getTextModel(state.mainPages[pi]);
    // Старый текст вырезаем из потока страницы, заменяя его пустым сдвигом той же ширины,
    // чтобы остальной текст строки не съехал.
    const repl = new Map();
    for (const e of list) for (const op of e.ops) {
      const r = m.runs[op], n = r.size ? (-r.adv * 1000 / r.size).toFixed(3) : '0', tj = ` [${n}] TJ `;
      const kind = m.tokOps[op].op;
      repl.set(op, kind === "'" ? ' T*' + tj : kind === '"' ? ` ${r.ws} Tw ${r.cs} Tc T*` + tj : tj);
    }
    const parts = [enc('q\n')];
    let pos = 0;
    for (const op of [...repl.keys()].sort((a, b) => a - b)) {
      const t = m.tokOps[op];
      parts.push(m.content.subarray(pos, t.start), enc(repl.get(op)));
      pos = t.end;
    }
    parts.push(m.content.subarray(pos), enc('\nQ\n'));
    const subst = [];
    for (const e of list) {
      if (!e.text.trim()) continue;
      if (usesDocFont(e)) parts.push(enc(docFontBlock(e)));
      else subst.push(e);
    }
    const dp = doc.getPage(pi);
    dp.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(concatBytes(parts))));
    for (const e of subst) {
      const l = lookOf(e), fam = FONTS[l.family] ? l.family : 'sans', k = `${fam}-${l.bold}-${l.italic}`;
      if (!embedded.has(k)) {
        embedded.set(k, await embedFont(doc, fam, l.bold, l.italic));
      }
      dp.drawText(e.text, { x: e.userX, y: e.userY, size: e.sizeU, font: embedded.get(k),
                            color: rgb(...e.fill.map(v => v / 255)), rotate: degrees(e.angle) });
    }
  }
  return doc.save();
}

