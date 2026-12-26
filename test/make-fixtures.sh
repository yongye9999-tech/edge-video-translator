#!/usr/bin/env bash
# 生成测试用证书与视频素材
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)/fixtures"
mkdir -p "$DIR"

if [ ! -f "$DIR/cert.pem" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -keyout "$DIR/key.pem" -out "$DIR/cert.pem" \
    -days 3650 -subj "/CN=www.youtube.com" \
    -addext "subjectAltName=DNS:www.youtube.com,DNS:localhost,IP:127.0.0.1" 2>/dev/null
  echo "cert generated"
fi

if [ ! -f "$DIR/sample.mp4" ]; then
  ffmpeg -y -loglevel error \
    -f lavfi -i "color=c=0x101828:s=640x360:d=30" \
    -f lavfi -i "sine=frequency=330:duration=30" \
    -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest "$DIR/sample.mp4" 2>/dev/null \
  || ffmpeg -y -loglevel error -f lavfi -i "color=c=0x101828:s=640x360:d=30" \
    -c:v mpeg4 "$DIR/sample.mp4"
  echo "video generated"
fi

ls -la "$DIR"
