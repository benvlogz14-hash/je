#!/usr/bin/env bash
# Makes the Windows app on Linux: ./build/pack.sh "<file name without .exe>" (needs server/campaign-hq.exe and npm install).
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="$PWD/out/${1:-Campaign HQ}.exe"
[ -f server/campaign-hq.exe ] || { echo "Put campaign-hq.exe in desktop/server first."; exit 1; }
npx electron-builder --win dir --x64
NSIS=$(find "${XDG_CACHE_HOME:-$HOME/.cache}/electron-builder" -path '*/linux/makensis' | head -1)
[ -n "$NSIS" ] || { echo "makensis is missing: run 'npx electron-builder --win nsis' once to fetch it."; exit 1; }
NSISDIR="$(dirname "$(dirname "$NSIS")")" "$NSIS" -V2 "-DAPP=$PWD/out/win-unpacked" "-DOUT=$OUT" "-DICON=$PWD/build/icon.ico" build/installer.nsi
ls -la "$OUT"
