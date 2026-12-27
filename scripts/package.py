#!/usr/bin/env python3
"""打包扩展为可直接加载的 zip。"""
import json
import os
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, 'dist')

INCLUDE_FILES = ['manifest.json', 'README.md', 'LICENSE']
INCLUDE_DIRS = ['src']


def version():
    """版本号始终以 manifest.json 为准，避免打包名和扩展版本对不上。"""
    with open(os.path.join(ROOT, 'manifest.json'), 'r', encoding='utf-8') as f:
        return json.load(f)['version']


def collect():
    items = []
    for name in INCLUDE_FILES:
        path = os.path.join(ROOT, name)
        if os.path.isfile(path):
            items.append((path, name))
    for folder in INCLUDE_DIRS:
        base = os.path.join(ROOT, folder)
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if not d.startswith('.')]
            for filename in filenames:
                if filename.startswith('.'):
                    continue
                full = os.path.join(dirpath, filename)
                items.append((full, os.path.relpath(full, ROOT)))
    return items


def main():
    os.makedirs(DIST, exist_ok=True)
    target = os.path.join(DIST, '智译视频-v%s.zip' % version())
    items = collect()
    with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as zf:
        for full, rel in items:
            zf.write(full, rel)
    print('packed %d files -> %s (%.1f KB)' % (len(items), target, os.path.getsize(target) / 1024))


if __name__ == '__main__':
    main()
