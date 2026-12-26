#!/usr/bin/env python3
"""生成扩展图标（圆角渐变底 + 播放三角 + 字幕条）。"""
import os
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'src', 'icons')
os.makedirs(OUT, exist_ok=True)

START = (107, 138, 253)   # #6b8afd
END = (139, 92, 246)     # #8b5cf6


def make(size):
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

    # 播放三角
    tri = [(44 * s, 30 * s), (44 * s, 70 * s), (82 * s, 50 * s)]
    d.polygon(tri, fill=(255, 255, 255, 240))

    # 字幕条
    bar_h = max(2, int(9 * s))
    d.rounded_rectangle([22 * s, 88 * s, 106 * s, 88 * s + bar_h], radius=bar_h // 2, fill=(255, 255, 255, 235))
    d.rounded_rectangle([22 * s, 104 * s, 84 * s, 104 * s + bar_h], radius=bar_h // 2, fill=(255, 255, 255, 190))
    return img


base = make(512)
for size in (16, 48, 128):
    out = base.resize((size, size), Image.LANCZOS)
    out.save(os.path.join(OUT, 'icon%d.png' % size))
    print('wrote icon%d.png' % size)
