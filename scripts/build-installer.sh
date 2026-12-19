#!/usr/bin/env bash
# Build the Windows installer. The result lands in dist/.
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
local_app_data=$(cd /mnt/c && cmd.exe /c 'echo %LOCALAPPDATA%' 2>/dev/null | tr -d '\r')
work=$(wslpath -u "$local_app_data")/WinAiTools-build # builds need Windows' own node_modules

mkdir -p "$work"
old_lock=$([[ -f $work/package-lock.json ]] && sha256sum <"$work/package-lock.json" || true)
rsync -rt --delete --exclude node_modules --exclude test --exclude dist --exclude hooks "$repo/app/" "$work/"
rsync -rt --delete --include '*.py' --exclude '*' "$repo/hooks/" "$work/hooks/"
cd "$work"
if [[ ! -d node_modules || $old_lock != "$(sha256sum <package-lock.json)" ]]; then
  cmd.exe /c "npm.cmd ci --no-fund --no-audit" </dev/null
fi
rm -f dist/*.exe
cmd.exe /c "node_modules\\.bin\\electron-builder.cmd --win --publish never" </dev/null
mkdir -p "$repo/dist"
cp dist/WinAiTools-Overlay-Setup-*.exe "$repo/dist/"
ls -lh "$repo/dist/"
