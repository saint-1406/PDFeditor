// Сборка файла для сохранения. Страницы идут в порядке state.pages; вставленные из других PDF
// копируются в документ. Добавленные объекты пишутся в страницу как векторы и настоящий текст
// (их можно выделить и найти), маркер — как настоящее PDF-выделение, картинки — как картинки.
// Страница с «замазкой» превращается в изображение, чтобы скрытое действительно исчезло из файла.
import { state } from './state.js';
import { invert, applyM, num, rgbOf, enc } from './util.js';
import { embedFont } from './fonts.js';
import { drawAnnots } from './app.js';
import { textBaseline } from './textedit.js';
import { VERSION } from './version.js';

/** pages: только эти страницы (например, одну для «Сохранить страницу отдельно»); по умолчанию — все. */
export async function buildPdf(pages) {
  const { PDFDocument, degrees } = window.PDFLib;
  const doc = await PDFDocument.load(state.bytes, { ignoreEncryption: true, updateMetadata: false });
  doc.registerFontkit(window.fontkit);
  doc.setProducer(`OCTO PDF Editor ${VERSION} (pdf-lib)`);
  doc.setModificationDate(new Date());
  const list = (pages || state.pages).filter(p => !p.deleted);
  if (!list.length) throw new Error('нет страниц для сохранения');

  // страницы из других файлов: каждый источник копируется одним вызовом (общие шрифты — один раз)
  const foreign = new Map();
  for (const p of list) if (p.src !== 0 && !needsFlatten(p)) (foreign.get(p.src) ?? foreign.set(p.src, []).get(p.src)).push(p);
  const copies = new Map();
  for (const [src, ps] of foreign) {
    const lib = await PDFDocument.load(src.bytes, { ignoreEncryption: true });
    const copied = await doc.copyPages(lib, ps.map(p => p.index));
    ps.forEach((p, i) => copies.set(p, copied[i]));
  }
  const orig = doc.getPages(), used = new Set();
  const ctx = { doc, font: null, images: new Map(), gs: null };
  const out = [];
  for (const p of list) {
    let page;
    if (needsFlatten(p)) {
      page = await flattenPage(doc, p);
    } else if (p.src === 0) {
      page = used.has(p.index) ? (await doc.copyPages(doc, [p.index]))[0] : orig[p.index];
      used.add(p.index);
      if (p.annots.length) await drawObjects(ctx, page, p);
    } else {
      page = copies.get(p);
      if (p.annots.length) await drawObjects(ctx, page, p);
    }
    if (p.extraRot) page.setRotation(degrees((((page.getRotation().angle + p.extraRot) % 360) + 360) % 360));
    out.push(page);
  }
  for (let i = doc.getPageCount() - 1; i >= 0; i--) doc.removePage(i);
  for (const page of out) doc.addPage(page);
  return doc.save({ useObjectStreams: true });
}

const needsFlatten = p => p.annots.some(a => a.type === 'whiteout');

async function flattenPage(doc, p) {
  const { PDFPage } = window.PDFLib;
  const S = Math.min(300 / 72, Math.sqrt(40e6 / (p.baseW * p.baseH)));   // ~300 dpi
  const c = document.createElement('canvas');
  const viewport = p.pdfPage.getViewport({ scale: S });
  c.width = Math.ceil(viewport.width); c.height = Math.ceil(viewport.height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await p.pdfPage.render({ canvasContext: ctx, viewport }).promise;
  drawAnnots(ctx, p.annots, S);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
  c.width = c.height = 0;
  const jpg = await doc.embedJpg(await blob.arrayBuffer());
  const page = PDFPage.create(doc);
  page.setSize(p.baseW, p.baseH);
  page.drawImage(jpg, { x: 0, y: 0, width: p.baseW, height: p.baseH });
  return page;
}

/* ---------- объекты как содержимое страницы ---------- */
const col = hex => rgbOf(hex).map(v => num(v / 255)).join(' ');

async function imageRef(ctx, img) {
  if (ctx.images.has(img)) return ctx.images.get(img);
  let embedded;
  const src = img.src || '';
  const m = /^data:image\/(png|jpeg);base64,/.exec(src);
  if (m) {
    const bytes = Uint8Array.from(atob(src.slice(m[0].length)), ch => ch.charCodeAt(0));
    embedded = m[1] === 'png' ? await ctx.doc.embedPng(bytes) : await ctx.doc.embedJpg(bytes);
  } else {   // webp, gif и прочее — через холст в PNG
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    embedded = await ctx.doc.embedPng(await blob.arrayBuffer());
  }
  ctx.images.set(img, embedded);
  return embedded;
}

async function drawObjects(ctx, page, p) {
  const { PDFName, PDFNumber, PDFString, PDFHexString } = window.PDFLib;
  const doc = ctx.doc;
  const vp = p.pdfPage.getViewport({ scale: 1 });
  const M = invert(vp.transform);   // координаты страницы на экране (масштаб 1) → координаты PDF
  const node = page.node;
  let ops = `q ${M.map(num).join(' ')} cm\n`;
  const highlights = [];
  for (const a of p.annots) {
    if (a.type === 'rect') {
      const x = Math.min(a.x, a.x + a.w), y = Math.min(a.y, a.y + a.h);
      ops += `q ${col(a.color)} RG ${num(a.width)} w 0 j ${num(x)} ${num(y)} ${num(Math.abs(a.w))} ${num(Math.abs(a.h))} re S Q\n`;
    } else if (a.type === 'pen') {
      const pts = a.points.length === 1 ? [a.points[0], { x: a.points[0].x + 0.01, y: a.points[0].y }] : a.points;
      ops += `q ${col(a.color)} RG ${num(a.width)} w 1 J 1 j ${num(pts[0].x)} ${num(pts[0].y)} m`;
      for (const q of pts.slice(1)) ops += ` ${num(q.x)} ${num(q.y)} l`;
      ops += ' S Q\n';
    } else if (a.type === 'image') {
      const im = await imageRef(ctx, a.img);
      const name = node.newXObject('OctoIm', im.ref);
      const x = Math.min(a.x, a.x + a.w), y = Math.min(a.y, a.y + a.h), w = Math.abs(a.w), h = Math.abs(a.h);
      ops += `q ${num(w)} 0 0 ${num(-h)} ${num(x)} ${num(y + h)} cm ${name} Do Q\n`;
    } else if (a.type === 'text') {
      ctx.font ??= await embedFont(doc, 'sans', false, false);
      const name = node.newFontDictionary('OctoF', ctx.font.ref);
      ops += `q BT ${name} 1 Tf ${col(a.color)} rg\n`;
      a.text.split('\n').forEach((line, i) => {
        if (!line) return;
        ops += `${num(a.size)} 0 0 ${num(-a.size)} ${num(a.x)} ${num(textBaseline(a, i))} Tm ${ctx.font.encodeText(line).toString()} Tj\n`;
      });
      ops += 'ET Q\n';
    } else if (a.type === 'highlight') {
      highlights.push(a);
    }
  }
  ops += 'Q\n';
  if (ops.length > 20) {
    // старое содержимое — в q … Q, чтобы его настройки графики не задели наше
    const start = doc.context.register(doc.context.flateStream(enc('q\n')));
    const end = doc.context.register(doc.context.flateStream(enc('\nQ\n')));
    node.wrapContentStreams(start, end);
    node.addContentStream(doc.context.register(doc.context.flateStream(enc(ops))));
  }

  // маркер — настоящие выделения PDF: другие программы показывают их как выделения
  for (const a of highlights) {
    const x = Math.min(a.x, a.x + a.w), y = Math.min(a.y, a.y + a.h), w = Math.abs(a.w), h = Math.abs(a.h);
    const pts = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([px, py]) => applyM(M, px, py));
    const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
    const rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const c = rgbOf(a.color).map(v => v / 255);
    ctx.gs ??= doc.context.register(doc.context.obj({ Type: 'ExtGState', BM: 'Multiply', ca: 0.35, CA: 0.35 }));
    const ap = doc.context.stream(
      `q /GS0 gs ${c.map(num).join(' ')} rg ${pts[0].map(num).join(' ')} m ${pts[1].map(num).join(' ')} l ` +
      `${pts[3].map(num).join(' ')} l ${pts[2].map(num).join(' ')} l h f Q`,
      { Type: 'XObject', Subtype: 'Form', BBox: rect, Resources: { ExtGState: { GS0: ctx.gs } } });
    const annot = doc.context.obj({
      Type: 'Annot', Subtype: 'Highlight', Rect: rect,
      // порядок точек — как у Acrobat: верх-лево, верх-право, низ-лево, низ-право (в координатах экрана)
      QuadPoints: [...pts[0], ...pts[1], ...pts[2], ...pts[3]],
      C: c, CA: PDFNumber.of(0.35), F: 4,
      T: PDFHexString.fromText('OCTO PDF Editor'), M: PDFString.fromDate(new Date()),
      AP: { N: doc.context.register(ap) },
    });
    const ref = doc.context.register(annot);
    const annots = node.lookup(PDFName.of('Annots'));
    if (annots && typeof annots.push === 'function') annots.push(ref);
    else node.set(PDFName.of('Annots'), doc.context.obj([ref]));
  }
}
