#!/usr/bin/env bash
# band hero — start.sh
# Serves the game on http://127.0.0.1:8080/ and opens the browser.
# macOS: double-click start-macos.command instead.
# Linux: run ./start.sh (or: bash start.sh).
set -u
cd "$(dirname "$0")" || exit 1

PORT="${PORT:-8080}"
URL="http://127.0.0.1:${PORT}/"

# This script must stay in the folder that holds index.html.
if [ ! -f index.html ] || [ ! -f js/songs.js ]; then
  cat <<'EOF'
Этот лончер лежит не в папке игры: рядом нет index.html.

Что делать: скачайте ZIP всего репозитория, распакуйте ВСЕ файлы и запустите
start.sh (или start-macos.command) уже внутри распакованной папки.
Если запустить скрипт отдельно, сервер отдаст пустой каталог.
EOF
  exit 1
fi

echo "BAND HERO — local server"
echo "Keep this window open while you play. Ctrl+C stops the game."
echo

open_browser() {
  sleep 1
  if command -v open >/dev/null 2>&1; then
    open "$URL" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL" >/dev/null 2>&1 || true
  fi
}

if command -v python3 >/dev/null 2>&1; then
  open_browser &
  exec python3 -m http.server "$PORT" --bind 127.0.0.1
fi

if command -v node >/dev/null 2>&1; then
  open_browser &
  exec node tools/serve.js "$PORT"
fi

cat <<'EOF'
Не найден ни python3, ни node.

Варианты:
  1. Установите Python 3 (https://www.python.org/downloads/) или Node.js (https://nodejs.org/).
  2. Либо откройте игру через GitHub Pages: Settings -> Pages -> Deploy from a branch.

Не открывайте index.html напрямую как file:// — браузер заблокирует загрузку
встроенных записей, и треки из assets/music/ не заиграют.
EOF
exit 1
