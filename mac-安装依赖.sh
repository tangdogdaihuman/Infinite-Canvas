#!/bin/bash
cd "$(dirname "$0")" || exit 1

if ! python3 -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
    echo "[ERROR] Please install Python 3.10+."
    echo "Download: https://www.python.org/downloads/"
    exit 1
fi

if [ ! -x .venv/bin/python ] && ! python3 -m venv .venv; then
    echo "[ERROR] Could not create the project Python environment."
    exit 1
fi

echo "Installing dependencies from the local packages folder..."
if ! .venv/bin/python -m pip install --no-index --find-links=packages -r requirements.txt; then
    echo ""
    echo "[WARN] Offline install failed, trying online..."
    if ! .venv/bin/python -m pip install -r requirements.txt; then
        echo "[ERROR] Dependency installation failed."
        exit 1
    fi
fi

echo ""
echo "Done. Run 'bash mac-启动服务.sh' to start."
