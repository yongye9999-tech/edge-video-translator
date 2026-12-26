#!/usr/bin/env bash
# 语法自检：ESM 模块转 .mjs 后 node --check，内容脚本直接 check
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FAIL=0
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

while IFS= read -r f; do
  case "$f" in
    */background/*|*/core/*|*/ui/options.js|*/ui/popup.js)
      cp "$f" "$TMP/check.mjs"
      if ! node --check "$TMP/check.mjs"; then echo "FAIL $f"; FAIL=1; else echo "ok   $f"; fi
      ;;
    *)
      if ! node --check "$f"; then echo "FAIL $f"; FAIL=1; else echo "ok   $f"; fi
      ;;
  esac
done < <(find "$ROOT/src" -name '*.js' | sort)

python3 -c "import json,sys; json.load(open('$ROOT/manifest.json')); print('ok   manifest.json')" || FAIL=1
exit $FAIL
