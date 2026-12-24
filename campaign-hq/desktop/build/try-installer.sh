#!/usr/bin/env bash
# Runs the real setup file under wine around small stand-in programs, in a folder of its own that is deleted again:
# first install, updates (open, cut off by a power loss, files held, opened twice) and removal. A few minutes.
# Needs wine, xvfb-run and x86_64-w64-mingw32-gcc. Wine has no PowerShell, so close-app.ps1 itself is NOT run here.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
for x in wine xvfb-run x86_64-w64-mingw32-gcc; do command -v $x >/dev/null || { echo "$x is missing"; exit 1; }; done
T=$(mktemp -d); cd "$T"
NSIS=$("$HERE/check-installer.sh" --where)
[ "${NSIS%/linux/makensis}" = "$NSIS" ] || export NSISDIR="$(dirname "$(dirname "$NSIS")")"
clean() { chattr -i "$A" "$A.old" "$A.new" 2>/dev/null || true; win wineboot -k >/dev/null 2>&1 || true; for i in 1 2 3 4 5; do sleep 1; rm -rf "$T" 2>/dev/null && break; done; }
# Wine falls over when the environment is large, so it gets a small one.
win() { env -i HOME="$T" PATH=/usr/bin:/bin USER=u WINEDEBUG=-all WINEPREFIX="$T/w" timeout 90 xvfb-run -a wine "$@" >/dev/null 2>&1; }
C="$T/w/drive_c"; A="$C/users/u/AppData/Local/Programs/Campaign HQ"
trap clean EXIT
BAD=0; ok() { if eval "$1"; then echo "  ok   $2"; else echo "  FAIL $2"; BAD=1; fi; }
now() { [ "$(cat "$A/resources/app.asar" 2>/dev/null)" = "$1" ] && [ -f "$A/Campaign HQ.exe" ] && [ -f "$A/resources/server/campaign-hq.exe" ] && [ "$(ls "$A/many" | wc -l)" = 600 ]; }
alone() { [ ! -e "$A.old" ] && [ ! -e "$A.new" ]; }

echo '#include <windows.h>
int main(int c, char **v) { if (c > 1) Sleep(60000); return 0; }' > app.c
x86_64-w64-mingw32-gcc -mwindows app.c -o app.exe
for v in 1 2; do
  mkdir -p a$v/resources/server a$v/many; cp app.exe "a$v/Campaign HQ.exe"; cp app.exe a$v/resources/server/campaign-hq.exe; echo $v > a$v/resources/app.asar
  for i in $(seq 600); do head -c 40000 /dev/urandom > a$v/many/$i; done
  (cd "$HERE" && "$NSIS" -V1 -WX "-DAPP=$T/a$v" "-DOUT=$T/s$v.exe" "-DICON=$HERE/icon.ico" installer.nsi)
done
win wineboot -i || true
find "$C/windows" -iname powershell.exe -delete # as on a computer where it is blocked

win s1.exe /S; ok 'now 1 && alone' 'a first install'
win "$A/Campaign HQ.exe" stay & sleep 4
S=$(date +%s); win s2.exe /S; ok 'now 2 && alone' 'an update while it is open'
wait || true; ok '[ $(($(date +%s) - S)) -lt 40 ]' 'the open copy was closed, without PowerShell too'
mv "$A" "$A.old"; mkdir -p "$A.new"; win s1.exe /S; ok 'now 1 && alone' 'after an update cut off half way'
(win s2.exe /S || true) & sleep 1; win s2.exe /S || true; wait; ok 'now 2 && alone' 'opened twice, one after the other'
if chattr +i "$A" 2>/dev/null; then
  win s1.exe /S && R=0 || R=$?; chattr -i "$A"; ok 'now 2 && alone && [ $R = 2 ]' 'its files are held: the old copy stays'
  # Both copies held in the middle of the swap, for longer than it keeps trying to swap them.
  (until [ -e "$A.new/Remove Campaign HQ.exe" ]; do :; done; chattr +i "$A.new"; until chattr +i "$A.old" 2>/dev/null; do :; done; echo held > held; sleep 20; chattr -i "$A.new" "$A.old") & win s1.exe /S || true; wait
  ok 'now 2 || now 1' "held in the middle of the swap ($(cat held 2>/dev/null)): one that works is put back"
  win s2.exe /S; ok 'now 2 && alone' 'and the next update works'
else echo "  (not root: held files were not tried)"; fi
mkdir "$C/desk"; cp "$A/Remove Campaign HQ.exe" "$A/Campaign HQ.exe" "$C/desk/"; echo x > "$C/desk/letter.txt"
win "$C/desk/Remove Campaign HQ.exe" /S; for i in $(seq 20); do [ -e "$A" ] || break; sleep 1; done
ok '[ ! -e "$A" ] && [ -f "$C/desk/letter.txt" ]' 'removing takes only its own folder, wherever the remover was copied to'
[ $BAD = 0 ] && echo "the installer works"; exit $BAD
