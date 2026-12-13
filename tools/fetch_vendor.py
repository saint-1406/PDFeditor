"""Скачивает сторонние библиотеки и шрифты в app/vendor, чтобы приложение работало без интернета.

Каждый пакет берётся из реестра npm одним архивом, и его SHA-512 сверяется с тем, что
публикует реестр. Повторный запуск пропускает пакеты, которые уже на месте.

    python tools/fetch_vendor.py
"""
import base64
import hashlib
import io
import json
import shutil
import sys
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VENDOR = ROOT / 'app' / 'vendor'

VARIANTS = ['400Regular', '700Bold', '400Regular_Italic', '700Bold_Italic']

# пакет npm, версия, что из него взять: {путь в архиве: путь в vendor}
LIBS = [
    ('pdfjs-dist', '4.10.38', {
        'build/pdf.min.mjs': 'pdfjs/pdf.min.mjs',
        'build/pdf.worker.min.mjs': 'pdfjs/pdf.worker.min.mjs',
        'cmaps/': 'pdfjs/cmaps/',
        'standard_fonts/': 'pdfjs/standard_fonts/',
        'LICENSE': 'pdfjs/LICENSE',
    }),
    ('pdf-lib', '1.17.1', {'dist/pdf-lib.min.js': 'pdf-lib/pdf-lib.min.js', 'LICENSE.md': 'pdf-lib/LICENSE.md'}),
    ('@pdf-lib/fontkit', '1.1.1', {'dist/fontkit.umd.min.js': 'fontkit/fontkit.umd.min.js'}),
]

# семейство в приложении: (пакет @expo-google-fonts, версия, имя файла)
FONTS = {
    'sans': ('arimo', '0.4.3', 'Arimo'),
    'serif': ('tinos', '0.4.2', 'Tinos'),
    'mono': ('cousine', '0.4.3', 'Cousine'),
    'calibri': ('carlito', '0.4.1', 'Carlito'),
    'cambria': ('caladea', '0.4.2', 'Caladea'),
    'roboto': ('roboto', '0.4.3', 'Roboto'),
    'opensans': ('open-sans', '0.4.2', 'OpenSans'),
    'montserrat': ('montserrat', '0.4.2', 'Montserrat'),
    'lato': ('lato', '0.4.1', 'Lato'),
    'notosans': ('noto-sans', '0.4.2', 'NotoSans'),
    'notoserif': ('noto-serif', '0.4.2', 'NotoSerif'),
    'ptsans': ('pt-sans', '0.4.1', 'PTSans'),
    'ptserif': ('pt-serif', '0.4.1', 'PTSerif'),
}


def get(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'octo-pdf-editor-build'})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def tarball(name, version):
    meta = json.loads(get(f'https://registry.npmjs.org/{name}/{version}'))
    data = get(meta['dist']['tarball'])
    algo, digest = meta['dist']['integrity'].split('-', 1)
    if algo != 'sha512' or base64.b64encode(hashlib.sha512(data).digest()).decode() != digest:
        sys.exit(f'{name}@{version}: контрольная сумма архива не совпала')
    return tarfile.open(fileobj=io.BytesIO(data), mode='r:gz')


def extract(tar, wanted):
    """wanted: {путь в архиве (без package/), путь назначения}; путь, кончающийся на /, — папка."""
    done = set()
    for m in tar.getmembers():
        if not m.isfile() or not m.name.startswith('package/'):
            continue
        rel = m.name[len('package/'):]
        for src, dst in wanted.items():
            if src.endswith('/') and rel.startswith(src):
                out = VENDOR / dst / rel[len(src):]
            elif rel == src:
                out = VENDOR / dst
            else:
                continue
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(tar.extractfile(m).read())
            done.add(src)
    missing = set(wanted) - done
    if missing:
        sys.exit(f'в архиве нет: {", ".join(sorted(missing))}')


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    VENDOR.mkdir(parents=True, exist_ok=True)
    stamp = VENDOR / 'versions.json'
    want = {'libs': [[n, v] for n, v, _ in LIBS], 'fonts': FONTS}
    have = json.loads(stamp.read_text('utf-8')) if stamp.exists() else None
    if have == json.loads(json.dumps(want)) and '--force' not in sys.argv:
        print('vendor: всё на месте')
        return
    shutil.rmtree(VENDOR)
    VENDOR.mkdir(parents=True)
    for name, version, files in LIBS:
        print(f'{name}@{version}')
        extract(tarball(name, version), files)
    for fam, (pkg, version, base) in FONTS.items():
        print(f'@expo-google-fonts/{pkg}@{version}')
        extract(tarball(f'@expo-google-fonts/{pkg}', version),
                {f'{v}/{base}_{v}.ttf': f'fonts/{fam}/{v}.ttf' for v in VARIANTS})
    stamp.write_text(json.dumps(want, indent=1), 'utf-8')
    size = sum(f.stat().st_size for f in VENDOR.rglob('*') if f.is_file())
    print(f'vendor: {size / 1048576:.1f} МБ')


if __name__ == '__main__':
    main()
