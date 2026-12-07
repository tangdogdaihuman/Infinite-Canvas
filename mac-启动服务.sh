#!/bin/bash
cd "$(dirname "$0")" || exit 1

PYTHON=python3
if [ -x .venv/bin/python ]; then
  PYTHON=.venv/bin/python
fi
if ! "$PYTHON" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
  echo "[ERROR] Python 3.10+ is required."
  exit 1
fi
if ! "$PYTHON" -c 'import fastapi, uvicorn, websockets, requests, pydantic, python_multipart, httpx, PIL' 2>/dev/null; then
  echo "[ERROR] Missing dependencies. Run 'bash mac-安装依赖.sh' first."
  exit 1
fi

PORT="${APP_PORT:-38080}"
if ! [[ "$PORT" =~ ^[0-9]{1,5}$ ]] || (( 10#$PORT < 1 || 10#$PORT > 65535 )); then
  echo "[ERROR] APP_PORT must be an integer between 1 and 65535."
  exit 1
fi
export APP_PORT="$PORT"
if lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "[ERROR] Port $PORT is already in use. Close the current listener or set APP_PORT to another port."
  exit 1
fi

LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null)"
APP_URL="http://127.0.0.1:${PORT}/"

echo "Starting ComfyUI-API-Modelscope..."
echo "Local: ${APP_URL}"
if [ -n "$LAN_IP" ]; then
  echo "LAN: http://${LAN_IP}:${PORT}/"
fi
echo "Press Ctrl+C to stop."
echo ""

# Open browser after 3 seconds
sleep 3 && open "${APP_URL}" &

exec "$PYTHON" main.py
