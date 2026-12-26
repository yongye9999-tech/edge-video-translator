#!/usr/bin/env python3
"""生成扩展图标。

优先使用 assets/icons.b64.json 中的内置素材（无需第三方依赖，
克隆仓库后即可还原与发布包完全一致的图标）；若该文件缺失，
则用 Pillow 以代码绘制同样的图形。
"""
import base64
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'src', 'icons')
ASSETS = os.path.join(ROOT, 'assets', 'icons.b64.json')

START = (107, 138, 253)   # #6b8afd
END = (139, 92, 246)     # #8b5cf6


def from_assets():
    if not os.path.isfile(ASSETS):
        return False
    with open(ASSETS, 'r', encoding='utf-8') as f:
        icons = json.load(f)
    os.makedirs(OUT, exist_ok=True)
    for name, payload in icons.items():
        with open(os.path.join(OUT, name), 'wb') as f:
            f.write(base64.b64decode(payload))
        print('restored %s from assets' % name)
    return True


def draw(size):
    from PIL import Image, ImageDraw

    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    grad = Image.new('RGBA', (size, size))
    px = grad.load()
    for y in range(size):
        for x in range(size):
            t = (x / max(1, size - 1) * 0.45 + y / max(1, size - 1) * 0.55)
            px[x, y] = (
                int(START[0] + (END[0] - START[0]) * t),
                int(START[1] + (END[1] - START[1]) * t),
                int(START[2] + (END[2] - START[2]) * t),
                255,
            )

    mask = Image.new('L', (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * 0.22), fill=255)
    img.paste(grad, (0, 0), mask)

    d = ImageDraw.Draw(img)
    s = size / 128.0

    d.polygon([(44 * s, 30 * s), (44 * s, 70 * s), (82 * s, 50 * s)], fill=(255, 255, 255, 240))

    bar_h = max(2, int(9 * s))
    d.rounded_rectangle([22 * s, 88 * s, 106 * s, 88 * s + bar_h], radius=bar_h // 2, fill=(255, 255, 255, 235))
    d.rounded_rectangle([22 * s, 104 * s, 84 * s, 104 * s + bar_h], radius=bar_h // 2, fill=(255, 255, 255, 190))
    return img


def main():
    if from_assets():
        return
    try:
        import PIL  # noqa: F401
    except ImportError:
        raise SystemExit('缺少 assets/icons.b64.json 且未安装 pillow，无法生成图标')
    os.makedirs(OUT, exist_ok=True)
    base = draw(512)
    for size in (16, 48, 128):
        base.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, 'icon%d.png' % size))
        print('wrote icon%d.png' % size)


if __name__ == '__main__':
    main()
