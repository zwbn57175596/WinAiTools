#!/usr/bin/env bash
# For development: copy the overlay to Windows and (re)start it.  --stop only stops it.
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
local_app_data=$(cd /mnt/c && cmd.exe /c 'echo %LOCALAPPDATA%' 2>/dev/null | tr -d '\r')
home=$(wslpath -u "$local_app_data")/WinAiTools
target=$home/app
electron=$target/node_modules/electron/dist/electron.exe

start_overlay() {
  local arguments="'\"$(wslpath -w "$target")\"'"
  local extra
  for extra in "$@"; do arguments+=",'$extra'"; done
  powershell.exe -NoProfile -Command \
    "Start-Process -FilePath '$(wslpath -w "$electron")' -WorkingDirectory '$(wslpath -w "$home")' -ArgumentList $arguments" </dev/null
}

stop_overlay() {
  [[ -f $electron && -f $target/main.js && -f $home/overlay/app.json ]] || return 0
  start_overlay --stop
  for _ in $(seq 50); do
    [[ -f $home/overlay/app.json ]] || { sleep 1; return 0; }
    sleep 0.2
  done
  echo "浮窗没有在 10 秒内退出，请从托盘图标退出后重试。" >&2
  return 1
}

stop_overlay
[[ ${1:-} == --stop ]] && exit 0

mkdir -p "$target"
old_lock=$([[ -f $target/package-lock.json ]] && sha256sum <"$target/package-lock.json" || true)
rsync -rt --delete --exclude node_modules --exclude test --exclude dist --exclude hooks "$repo/app/" "$target/"
rsync -rt --delete --include '*.py' --exclude '*' "$repo/hooks/" "$target/hooks/"
if [[ ! -f $electron || $old_lock != "$(sha256sum <"$target/package-lock.json")" ]]; then
  (cd "$target" && cmd.exe /c "npm.cmd ci --no-fund --no-audit && node node_modules\\electron\\install.js" </dev/null)
fi
start_overlay
for _ in $(seq 50); do
  [[ -f $home/overlay/app.json ]] && { echo "浮窗已启动。"; exit 0; }
  sleep 0.2
done
echo "浮窗没有启动，看看 $home/overlay.log" >&2
exit 1
