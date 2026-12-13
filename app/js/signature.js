// Подпись: рисуется в окне, хранится на этом устройстве (до 4 штук), ставится на страницу как картинка.
import { $, el, icon, toast } from './util.js';
import { placeImage } from './app.js';

const KEY = 'octo.signatures';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };
const store = list => { try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, 4))); } catch { toast('Не удалось запомнить подпись.', 'warn'); } };

export function initSignature() {
  const d = $('#signDialog'), pad = $('#signPad'), ctx = pad.getContext('2d');
  let strokes = [], cur = null;

  const redraw = () => {
    ctx.clearRect(0, 0, pad.width, pad.height);
    ctx.lineCap = ctx.lineJoin = 'round';
    for (const s of strokes) {
      ctx.strokeStyle = s.color; ctx.lineWidth = s.width;
      ctx.beginPath();
      const pts = s.pts;
      ctx.moveTo(pts[0].x, pts[0].y);
      // сглаживание: кривые через середины отрезков
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) / 2, my = (pts[i].y + pts[i + 1].y) / 2;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
      }
      const last = pts.at(-1);
      ctx.lineTo(last.x + (pts.length === 1 ? 0.1 : 0), last.y);
      ctx.stroke();
    }
  };
  const pos = e => {
    const r = pad.getBoundingClientRect();
    return { x: (e.clientX - r.left) * pad.width / r.width, y: (e.clientY - r.top) * pad.height / r.height };
  };
  pad.addEventListener('pointerdown', e => {
    try { pad.setPointerCapture(e.pointerId); } catch {}
    cur = { color: $('#signColor').value, width: +$('#signWidth').value * 2.2, pts: [pos(e)] };
    strokes.push(cur);
    redraw();
  });
  pad.addEventListener('pointermove', e => {
    if (!cur) return;
    const evs = e.getCoalescedEvents?.();
    for (const ev of evs?.length ? evs : [e]) cur.pts.push(pos(ev));
    redraw();
  });
  const end = () => { cur = null; };
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
  $('#signClear').addEventListener('click', () => { strokes = []; redraw(); });
  $('#signCancel').addEventListener('click', () => d.close());

  const renderSaved = () => {
    const box = $('#savedSigns');
    box.replaceChildren();
    for (const [i, url] of load().entries()) {
      const item = el('div', 'saved-sign');
      item.title = 'Поставить эту подпись';
      const img = el('img'); img.src = url; img.alt = 'Подпись';
      const del = el('button', '', icon('x')); del.title = 'Забыть подпись';
      del.addEventListener('click', e => { e.stopPropagation(); const l = load(); l.splice(i, 1); store(l); renderSaved(); });
      item.append(img, del);
      item.addEventListener('click', () => { d.close(); use(url); });
      box.append(item);
    }
  };

  $('#signUse').addEventListener('click', () => {
    if (!strokes.length) { toast('Сначала распишитесь в поле.', 'warn'); return; }
    const url = trimmed();
    const list = load().filter(u => u !== url);
    list.unshift(url);
    store(list);
    d.close();
    use(url);
  });

  /** PNG только с самой подписью (без пустых полей). */
  function trimmed() {
    const { data, width, height } = ctx.getImageData(0, 0, pad.width, pad.height);
    let x0 = width, y0 = height, x1 = 0, y1 = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    const m = 6, w = Math.max(1, x1 - x0 + 1 + 2 * m), h = Math.max(1, y1 - y0 + 1 + 2 * m);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(pad, x0 - m, y0 - m, w, h, 0, 0, w, h);
    return c.toDataURL('image/png');
  }

  function use(url) {
    const img = new Image();
    img.onload = () => { img.isSignature = true; placeImage(img); };
    img.src = url;
  }

  document.addEventListener('octo:signature', () => {
    strokes = []; redraw(); renderSaved();
    d.showModal();
  });
}
