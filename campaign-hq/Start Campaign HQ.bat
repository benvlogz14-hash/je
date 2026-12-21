@echo off
rem Starts Campaign HQ on this computer and opens it in the browser.
rem Keep this window open while you use Campaign HQ: closing it stops Campaign HQ.
setlocal EnableExtensions
cd /d "%~dp0"
title Campaign HQ

rem Find the program: next to this file (the download), or where a build from the source code puts it.
set "HQ_EXE="
if exist "%~dp0campaign-hq.exe" set "HQ_EXE=%~dp0campaign-hq.exe"
if not defined HQ_EXE if exist "%~dp0target\release\campaign-hq.exe" set "HQ_EXE=%~dp0target\release\campaign-hq.exe"
if not defined HQ_EXE if exist "%~dp0target\x86_64-pc-windows-gnu\release\campaign-hq.exe" set "HQ_EXE=%~dp0target\x86_64-pc-windows-gnu\release\campaign-hq.exe"
if not defined HQ_EXE (
  echo.
  echo  Campaign HQ is not in this folder yet.
  echo  Download it from GitHub: open the repository, click Actions, open the newest "Campaign HQ" run,
  echo  download "campaign-hq-windows-x86_64" and unzip it into this folder:
  echo  %~dp0
  echo.
  pause
  exit /b 1
)

rem Settings. The data stays in the "data" folder next to this file unless HQ_DATA is already set.
if not defined HQ_PORT set "HQ_PORT=4300"
if not defined HQ_DATA set "HQ_DATA=%~dp0data"
rem Only this computer (and Cloudflare Tunnel running on it) can reach Campaign HQ directly.
if not defined HQ_BIND set "HQ_BIND=127.0.0.1"
rem Your public address, if you made public-address.txt (see deploy\HOME-PC.md).
if not defined HQ_PUBLIC_URL if exist "%~dp0public-address.txt" set /p HQ_PUBLIC_URL=<"%~dp0public-address.txt"

set "HQ_LOCAL=http://localhost:%HQ_PORT%/"

rem Already running? Then just open it.
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 'http://127.0.0.1:%HQ_PORT%/healthz' | Out-Null; exit 0 } catch { exit 1 }" >nul 2>&1
if not errorlevel 1 (
  echo Campaign HQ is already running. Opening it in your browser.
  start "" "%HQ_LOCAL%"
  timeout /t 3 >nul
  exit /b 0
)

echo.
echo  Starting Campaign HQ. Your browser opens it in a moment.
echo  Keep this window open while you use it. To stop Campaign HQ, close this window.
echo  Data folder: %HQ_DATA%
if defined HQ_PUBLIC_URL echo  Public address: %HQ_PUBLIC_URL%
echo.

rem Open the browser as soon as Campaign HQ answers (it waits up to a minute).
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "for ($i = 0; $i -lt 60; $i++) { try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 'http://127.0.0.1:%HQ_PORT%/healthz' | Out-Null; Start-Process '%HQ_LOCAL%'; break } catch { Start-Sleep -Seconds 1 } }"

"%HQ_EXE%" %*
set "HQ_EXIT=%ERRORLEVEL%"
if not "%HQ_EXIT%"=="0" (
  echo.
  echo  Campaign HQ stopped. The message above says why.
  echo  If it says the port is in use, Campaign HQ may already be running in another window.
  echo.
  pause
)
exit /b %HQ_EXIT%
