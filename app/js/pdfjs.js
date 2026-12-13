// pdf.js из vendor/ с картами кодировок и стандартными шрифтами: PDF без встроенных шрифтов
// (и азиатские) показываются правильно и без интернета.
import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';

const base = new URL('../vendor/pdfjs/', import.meta.url);
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', base).href;

const OPTS = {
  cMapUrl: new URL('cmaps/', base).href,
  cMapPacked: true,
  standardFontDataUrl: new URL('standard_fonts/', base).href,
  isEvalSupported: false,
};

export function openDoc(bytes, password) {
  return pdfjsLib.getDocument({ data: bytes.slice(), password, ...OPTS }).promise;
}

export { pdfjsLib };
