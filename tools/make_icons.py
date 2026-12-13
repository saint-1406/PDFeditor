"""Рисует значок приложения (тот же, что app/img/icon.svg) в PNG и ICO.

    python tools/make_icons.py

Нужен Pillow. Результат: app/img/icon-192.png, app/img/icon-512.png, launcher/icon.ico.
"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
N = 1024
K = N / 512


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def draw():
    # фон: диагональный градиент в скруглённом квадрате
    grad = Image.new('RGB', (N, N))
    px = grad.load()
    a, b = (0x5b, 0x8c, 0xff), (0x7c, 0x3a, 0xed)
    for y in range(N):
        for x in range(N):
            px[x, y] = lerp(a, b, (x + y) / (2 * N))
    mask = Image.new('L', (N, N), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, N - 1, N - 1], radius=int(112 * K), fill=255)
    img = Image.new('RGBA', (N, N), (0, 0, 0, 0))
    img.paste(grad, (0, 0), mask)
    d = ImageDraw.Draw(img)
    s = lambda *v: [round(c * K) for c in v]
    # лист с загнутым углом
    d.polygon(s(150, 96, 300, 96, 384, 180, 384, 400, 360, 424, 150, 424, 126, 400, 126, 120), fill=(246, 247, 252))
    d.rounded_rectangle(s(126, 96, 384, 424), radius=round(24 * K), fill=None)
    d.polygon(s(300, 96, 300, 156, 324, 180, 384, 180), fill=(199, 205, 234))
    for y, w in ((214, 150), (256, 110), (298, 130)):
        d.rounded_rectangle(s(166, y, 166 + w, y + 18), radius=round(9 * K), fill=(182, 191, 224))
    # карандаш
    d.polygon(s(332, 382, 424, 290, 387, 253, 295, 345), fill=(255, 107, 139))
    d.polygon(s(281, 396, 295, 345, 332, 382), fill=(255, 208, 218))
    d.line(s(387, 253, 424, 290), fill=(255, 255, 255), width=round(10 * K))
    return img


def main():
    img = draw()
    (ROOT / 'app' / 'img').mkdir(parents=True, exist_ok=True)
    for n in (192, 512):
        img.resize((n, n), Image.LANCZOS).save(ROOT / 'app' / 'img' / f'icon-{n}.png', optimize=True)
    (ROOT / 'launcher').mkdir(exist_ok=True)
    img.resize((256, 256), Image.LANCZOS).save(ROOT / 'launcher' / 'icon.ico',
                                               sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print('icons: ok')


if __name__ == '__main__':
    main()
