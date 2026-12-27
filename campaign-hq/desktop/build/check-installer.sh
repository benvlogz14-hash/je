#!/usr/bin/env bash
# Checks installer.nsi by building it around a few empty files (a second or two, nothing is kept). A warning counts as a
# mistake. `--where` only prints which makensis would be used.
set -euo pipefail
cd "$(dirname "$0")"
NSIS=$(command -v makensis || find "${XDG_CACHE_HOME:-$HOME/.cache}/electron-builder" -path '*/linux/makensis' 2>/dev/null | head -1)
[ -n "$NSIS" ] || { echo "makensis is missing: run 'npx electron-builder --win nsis' in desktop once to fetch it." >&2; exit 1; }
[ "${1:-}" = "--where" ] && { echo "$NSIS"; exit 0; }
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/app/resources/server"
touch "$T/app/Campaign HQ.exe" "$T/app/resources/app.asar" "$T/app/resources/server/campaign-hq.exe"; touch "$T/app/other.txt"
[ "${NSIS%/linux/makensis}" = "$NSIS" ] || export NSISDIR="$(dirname "$(dirname "$NSIS")")"
"$NSIS" -V2 -WX "-DAPP=$T/app" "-DOUT=${1:-$T/test.exe}" "-DICON=$PWD/icon.ico" installer.nsi
echo "installer.nsi is good"
