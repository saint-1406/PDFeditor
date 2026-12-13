// Состояние открытого документа и редактора.
//
// Страница (объект в state.pages, порядок массива — порядок страниц в файле):
//   src      — 0 для страниц открытого файла, иначе объект источника { name, bytes, pdf } (вставленный PDF);
//   index    — номер страницы в своём источнике (с нуля);
//   pdfPage  — страница pdf.js для показа (у страниц файла — из рабочей версии с правками текста);
//   origPage — она же из исходного файла (по ней разбирается текст);
//   baseW/H  — размер при масштабе 1 с учётом собственного поворота; extraRot — добавленный поворот;
//   deleted  — удалена (до сохранения можно вернуть); annots — добавленные объекты (координаты при масштабе 1).
export const state = {
  name: '', bytes: null, pdf: null, pages: [], mainPages: [], allPages: new Set(),
  zoom: 1.25, zoomMode: null, tool: 'select', selected: null,
  color: '#e11d48', fontSize: 16, lineWidth: 3, pendingImage: null, dirty: false, propFor: null,
  origBytes: null, origPdf: null, origLib: null, edits: [], rebuilding: null,
  hover: null, hoverKey: null, caret: null, fontInfo: new Map(), current: 0,
};

/** Что происходит прямо сейчас: перетаскивание, открытый редактор строки, набор текста. */
export const ui = { drag: null, textEditor: null, typing: null };

export const history = { undo: [], redo: [] };

export const HINTS = {
  select: 'Кликните в строку документа и печатайте или вставляйте (Ctrl+V). Выделенный текст заменяется набранным, Delete — удаляет.',
  text: 'Кликните по тексту документа, чтобы исправить строку (Enter — готово, Esc — отмена). Клик по пустому месту — новая надпись.',
  pen: 'Рисуйте, удерживая кнопку мыши (или пальцем).',
  rect: 'Протяните, чтобы нарисовать рамку.',
  highlight: 'Протяните по фрагменту или выделите текст и нажмите «Маркер».',
  whiteout: 'Закрасьте ненужный фрагмент — он исчезнет из файла при сохранении.',
  placeImage: 'Кликните на странице, куда поставить картинку или подпись.',
};
