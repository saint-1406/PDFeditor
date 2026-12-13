// Где запущено приложение и что это даёт:
//  • Android (android/…/MainActivity.java): мост OctoAndroid — файлы «Открыть с помощью», сохранение
//    через системный диалог, «Поделиться», цвет системных панелей;
//  • Windows portable (launcher/OctoPDF.cs): локальный сервер на 127.0.0.1 отдаёт файл, с которым
//    запустили программу, и ждёт сигналов, что окно ещё открыто;
//  • обычный браузер / GitHub Pages: офлайн-копия через service worker, «Поделиться» — где есть.
import { $, toast } from './util.js';
import { openBytes } from './app.js';

export const platform = { android: null, launcher: false, share: null };

const toB64 = bytes => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));

export async function initPlatform() {
  const A = window.OctoAndroid;
  if (A) {
    document.documentElement.classList.add('android');
    const pending = new Map();
    let seq = 0;
    window.octoSaved = (id, ok) => { pending.get(id)?.(!!ok); pending.delete(id); };
    platform.android = {
      save: (bytes, name) => new Promise(res => { const id = ++seq; pending.set(id, res); A.saveFile(toB64(bytes), name, id); }),
      setTheme: t => A.setTheme?.(t),
    };
    platform.share = async (bytes, name) => A.shareFile(toB64(bytes), name);
    window.octoIncoming = () => takeAndroid(A);
    A.setTheme?.(document.documentElement.dataset.theme);
    takeAndroid(A);
  } else if (/^(127\.0\.0\.1|localhost)$/.test(location.hostname) &&
             (new URLSearchParams(location.search).has('octo') || sessionStorage.getItem('octo.launcher'))) {
    sessionStorage.setItem('octo.launcher', '1');   // запускатор открывает окно с ?octo
    try {
      const r = await fetch('/__octo/info', { cache: 'no-store' });
      if (r.ok && (await r.json()).app === 'octo-pdf') startLauncher();
    } catch {}
  }
  if (!A && navigator.canShare?.({ files: [new File([''], 'a.pdf', { type: 'application/pdf' })] })) {
    platform.share = async (bytes, name) => navigator.share({ files: [new File([bytes], name, { type: 'application/pdf' })], title: name });
  }
  $('#shareBtn').hidden = !platform.share;
  if (!A && !platform.launcher && location.protocol === 'https:' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(e => console.warn('service worker:', e));
  }
}

function takeAndroid(A) {
  const raw = A.takeIncoming?.();
  if (!raw) return;
  try {
    const { name, data } = JSON.parse(raw);
    openBytes(fromB64(data), name || 'document.pdf');
  } catch (e) {
    toast('Не удалось открыть файл: ' + e.message, 'error');
  }
}

async function startLauncher() {
  platform.launcher = true;
  document.documentElement.classList.add('desktop');
  const ping = () => fetch('/__octo/ping', { method: 'POST', cache: 'no-store' }).catch(() => {});
  ping();
  setInterval(ping, 15000);
  addEventListener('pagehide', () => navigator.sendBeacon('/__octo/bye'));
  // файл, с которым запустили программу (или который передала вторая копия)
  const take = async () => {
    try {
      const r = await fetch('/__octo/open', { cache: 'no-store' });
      if (r.status !== 200) return;
      const name = decodeURIComponent(r.headers.get('X-File-Name') || 'document.pdf');
      await openBytes(new Uint8Array(await r.arrayBuffer()), name);
    } catch (e) { console.warn(e); }
  };
  await take();
  setInterval(take, 1500);
}
