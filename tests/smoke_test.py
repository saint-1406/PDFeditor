"""Сквозная проверка редактора в настоящем браузере (Playwright).

    pip install playwright && python -m playwright install chromium
    python tests/smoke_test.py            # Chromium из Playwright
    python tests/smoke_test.py --edge     # установленный Microsoft Edge

Открывает tests/fixtures/guide.pdf, правит строку текста (тем же шрифтом документа), добавляет
рисунок, рамку, маркер и надпись, вставляет пустую страницу, меняет порядок, сохраняет и проверяет
получившийся файл: текст, порядок страниц, выделение как настоящую аннотацию PDF.
"""
import functools
import http.server
import json
import sys
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / 'app'
FIXTURE = ROOT / 'tests' / 'fixtures' / 'guide.pdf'

SCENARIO = r"""
async (b64) => {
  const E = window.pdfEditor, s = E.state, sleep = ms => new Promise(r => setTimeout(r, ms));
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  if (!(await E.loadPdf(bytes, 'guide.pdf'))) throw new Error('loadPdf failed');
  await sleep(800);
  const p0 = s.pages[0];

  // 1. строка документа: выделить «old_handle» и вставить новый текст
  const span = [...document.querySelectorAll('.textLayer span')].find(x => x.textContent.includes('old_handle'));
  if (!span) throw new Error('text layer has no "old_handle"');
  const t = span.firstChild, i = t.textContent.indexOf('old_handle');
  const rg = document.createRange(); rg.setStart(t, i); rg.setEnd(t, i + 10);
  getSelection().removeAllRanges(); getSelection().addRange(rg);
  const dt = new DataTransfer(); dt.setData('text/plain', 'new_handle');
  document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  await sleep(1200);
  const ta = document.querySelector('textarea.pdf-text');
  if (!ta) throw new Error('line editor did not open');
  const lineValue = ta.value;
  ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await s.rebuilding;
  await sleep(300);

  // 2. объекты поверх страницы
  const ir = p0.els.inner.getBoundingClientRect(), z = s.zoom;
  const fire = (type, x, y) => p0.els.oc.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0,
    clientX: ir.left + x * z, clientY: ir.top + y * z, pointerId: 1, pointerType: 'mouse' }));
  E.setTool('pen'); fire('pointerdown', 100, 400); for (let k = 0; k < 10; k++) fire('pointermove', 100 + k * 8, 400 + k); fire('pointerup', 180, 410);
  E.setTool('rect'); fire('pointerdown', 300, 380); fire('pointermove', 450, 450); fire('pointerup', 450, 450);
  E.setTool('highlight'); fire('pointerdown', 150, 140); fire('pointermove', 460, 156); fire('pointerup', 460, 156);
  E.setTool('text'); fire('pointerdown', 100, 500); fire('pointerup', 100, 500); await sleep(300);
  const lbl = document.querySelector('textarea.text-editor:not(.pdf-text)');
  if (!lbl) throw new Error('label editor did not open');
  lbl.value = 'Подпись ğüşİ'; lbl.dispatchEvent(new Event('input'));
  lbl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
  E.setTool('select');

  // 3. страницы: пустая после первой, затем она же — в начало; отмена и повтор
  document.querySelector('#addBlankBtn').click();
  await sleep(800);
  if (s.pages.length !== 2) throw new Error('blank page not added');
  const sidebar = await import('/js/sidebar.js');
  sidebar.movePage(s.pages[1], 0);
  document.querySelector('#undoBtn').click(); await sleep(200);
  document.querySelector('#redoBtn').click(); await sleep(200);

  const out = await E.buildPdf();
  const { pdfjsLib } = await import('/js/pdfjs.js');
  const doc = await pdfjsLib.getDocument({ data: out.slice() }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const pg = await doc.getPage(n);
    pages.push({
      text: (await pg.getTextContent()).items.map(x => x.str).join(' '),
      annots: (await pg.getAnnotations()).map(a => a.subtype),
    });
  }
  return { lineValue, edits: s.edits.length, pages, size: out.length };
}
"""


def serve():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(APP))
    handler.log_message = lambda *a: None
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    if not (APP / 'vendor' / 'pdfjs' / 'pdf.min.mjs').exists():
        sys.exit('app/vendor is missing: run python tools/fetch_vendor.py first')
    srv = serve()
    url = f'http://127.0.0.1:{srv.server_address[1]}/index.html'
    errors = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge' if '--edge' in sys.argv else None)
        page = browser.new_page(viewport={'width': 1400, 'height': 900})
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: m.type == 'error' and 'favicon' not in m.text and errors.append(m.text))
        page.goto(url)
        page.wait_for_function('window.pdfEditor && window.PDFLib && window.fontkit')
        import base64
        res = page.evaluate(SCENARIO, base64.b64encode(FIXTURE.read_bytes()).decode())
        browser.close()
    srv.shutdown()
    print(json.dumps(res, ensure_ascii=False, indent=1)[:3000])

    problems = []
    if res['lineValue'] != 'Instagram: @new_handle':
        problems.append(f"line editor value: {res['lineValue']!r}")
    if len(res['pages']) != 2:
        problems.append(f"expected 2 pages, got {len(res['pages'])}")
    else:
        blank, main_page = res['pages']
        if blank['text'].strip():
            problems.append('the blank page is not first')
        if 'new_handle' not in main_page['text'] or 'old_handle' in main_page['text']:
            problems.append('the edited line was not written into the file')
        if 'Подпись ğüşİ' not in main_page['text']:
            problems.append('the label is not real text in the file')
        if 'Highlight' not in main_page['annots']:
            problems.append('the highlight is not a PDF annotation')
    if errors:
        problems.append('browser errors: ' + ' | '.join(errors))
    if problems:
        print('FAILED:\n  ' + '\n  '.join(problems))
        sys.exit(1)
    print('smoke test: ok')


if __name__ == '__main__':
    main()
