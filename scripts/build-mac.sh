#!/usr/bin/env bash
# Build the macOS app. Runs on a Mac only; needs Node.js. The result lands in dist/.
set -euo pipefail

[[ $(uname) == Darwin ]] || { echo "只能在 Mac 上运行。" >&2; exit 1; }

repo=$(cd "$(dirname "$0")/.." && pwd)
work=$HOME/Library/Caches/WinAiTools-build

mkdir -p "$work/hooks" "$repo/dist"
rsync -rt --delete --exclude node_modules --exclude test --exclude dist --exclude hooks "$repo/app/" "$work/"
rsync -rt --delete --include '*.py' --exclude '*' "$repo/hooks/" "$work/hooks/"
cd "$work"
npm ci --no-fund --no-audit
rm -rf dist
npx electron-builder --mac --publish never
cp dist/WinAiTools-Overlay-*.dmg "$repo/dist/"
ls -lh "$repo/dist/"
