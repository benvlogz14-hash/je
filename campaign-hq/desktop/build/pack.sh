#!/usr/bin/env bash
# Makes the Windows app on Linux: ./build/pack.sh "<file name without .exe>" (needs server/campaign-hq.exe and npm install).
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="$PWD/out/${1:-Campaign HQ}.exe"
[ -f server/campaign-hq.exe ] || { echo "Put campaign-hq.exe in desktop/server first."; exit 1; }
# DEMO=1 makes the demo: a separate program filled with the sample campaign.
npx electron-builder --win dir --x64 ${DEMO:+-c.extraMetadata.demo=true}
build/check-installer.sh
NSIS=$(build/check-installer.sh --where)
NSISDIR="$(dirname "$(dirname "$NSIS")")" "$NSIS" -V2 "-DAPP=$PWD/out/win-unpacked" "-DOUT=$OUT" "-DICON=$PWD/build/icon.ico" "-DVER=$(node -p "require('./package.json').version")" ${DEMO:+-DDEMO} -WX build/installer.nsi
ls -la "$OUT"
