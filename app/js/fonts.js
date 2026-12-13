// Шрифты для нового текста. Если нужные буквы есть в исходном шрифте документа — новый текст пишется
// тем же шрифтом (pdftext.js). Иначе используется один из шрифтов ниже (все с кириллицей и латиницей
// с диакритикой); первые пять совпадают по ширине букв с Arial, Times New Roman, Courier New, Calibri
// и Cambria. Файлы лежат в vendor/fonts (tools/fetch_vendor.py); без них берутся из сети.
export const FONTS = {
  sans: ['arimo', '0.4.3', 'Arimo', 'Arial (Arimo)'],
  serif: ['tinos', '0.4.2', 'Tinos', 'Times New Roman (Tinos)'],
  mono: ['cousine', '0.4.3', 'Cousine', 'Courier New (Cousine)'],
  calibri: ['carlito', '0.4.1', 'Carlito', 'Calibri (Carlito)'],
  cambria: ['caladea', '0.4.2', 'Caladea', 'Cambria (Caladea)'],
  roboto: ['roboto', '0.4.3', 'Roboto', 'Roboto'],
  opensans: ['open-sans', '0.4.2', 'OpenSans', 'Open Sans'],
  montserrat: ['montserrat', '0.4.2', 'Montserrat', 'Montserrat'],
  lato: ['lato', '0.4.1', 'Lato', 'Lato'],
  notosans: ['noto-sans', '0.4.2', 'NotoSans', 'Noto Sans'],
  notoserif: ['noto-serif', '0.4.2', 'NotoSerif', 'Noto Serif'],
  ptsans: ['pt-sans', '0.4.1', 'PTSans', 'PT Sans'],
  ptserif: ['pt-serif', '0.4.1', 'PTSerif', 'PT Serif'],
};
export const DEFAULT_METRICS = [0.9, 0.22];
export const fontMetrics = {};
export const EDIT_LH = 1.3;
const fontCache = new Map();
export const cssFamily = fam => 'Ed_' + fam;
const VENDOR = new URL('../vendor/fonts/', import.meta.url);

function fontUrls(fam, bold, italic) {
  const [pkg, ver, name] = FONTS[fam] || FONTS.sans;
  const v = (bold ? '700Bold' : '400Regular') + (italic ? '_Italic' : '');
  return [new URL(`${fam}/${v}.ttf`, VENDOR).href,
          `https://cdn.jsdelivr.net/npm/@expo-google-fonts/${pkg}@${ver}/${v}/${name}_${v}.ttf`];
}

async function fetchFirst(urls) {
  let err;
  for (const u of urls) {
    try {
      const r = await fetch(u);
      if (r.ok) return await r.arrayBuffer();
      err = new Error('HTTP ' + r.status);
    } catch (e) { err = e; }
  }
  throw err;
}

/** Байты шрифта (для pdf-lib); заодно шрифт подключается к странице как CSS-шрифт. */
export function loadFont(fam, bold, italic) {
  if (!FONTS[fam]) fam = 'sans';
  const k = `${fam}-${!!bold}-${!!italic}`;
  if (!fontCache.has(k)) {
    const pr = (async () => {
      const buf = await fetchFirst(fontUrls(fam, bold, italic));
      try {
        const fk = window.fontkit.create(new Uint8Array(buf));
        fontMetrics[fam] ??= [fk.ascent / fk.unitsPerEm, -fk.descent / fk.unitsPerEm];
      } catch {}
      const face = new FontFace(cssFamily(fam), buf.slice(0), { weight: bold ? '700' : '400', style: italic ? 'italic' : 'normal' });
      document.fonts.add(await face.load());
      return buf;
    })();
    pr.catch(() => fontCache.delete(k));
    fontCache.set(k, pr);
  }
  return fontCache.get(k);
}

// fontkit 1.1.1 не читает некоторые глифы Cousine и Carlito, и полный шрифт (subset: false) падает
// при сохранении. Целиком встраиваем только шрифты, у которых читаются все глифы; иначе — подмножество.
const fullOk = new Map();
function canEmbedWhole(k, buf) {
  if (!fullOk.has(k)) {
    let ok = true;
    try {
      const f = window.fontkit.create(new Uint8Array(buf));
      for (let g = 0; g < f.numGlyphs; g++) f.getGlyph(g).advanceWidth;
    } catch { ok = false; }
    fullOk.set(k, ok);
  }
  return fullOk.get(k);
}

/** Встраивает шрифт в документ pdf-lib: целиком (текст потом можно править в любом редакторе), если получится. */
export async function embedFont(doc, fam, bold, italic) {
  if (!FONTS[fam]) fam = 'sans';
  const buf = await loadFont(fam, bold, italic);
  return doc.embedFont(new Uint8Array(buf), { subset: !canEmbedWhole(`${fam}-${!!bold}-${!!italic}`, buf) });
}

export const cssFont = (e, px) =>
  `${e.italic ? 'italic ' : ''}${e.bold ? 700 : 400} ${px}px ${cssFamily(FONTS[e.family] ? e.family : 'sans')}, Arial, sans-serif`;
