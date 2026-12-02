@echo off
chcp 65001 >nul
title Streak Solo - Public Link
setlocal

set "CF_DIR=%LOCALAPPDATA%\StreakSolo"
set "CF=%CF_DIR%\cloudflared.exe"

if not exist "%CF_DIR%" mkdir "%CF_DIR%"

echo.
echo   Checking the local Streak Solo server...
curl.exe -s --max-time 4 http://127.0.0.1:8100/api/health >nul
if errorlevel 1 (
  echo.
  echo   The local server is not running.
  echo   Start "Start Streak Solo.bat" first, then run this again.
  echo.
  pause
  exit /b 1
)

if not exist "%CF%" (
  if exist "%LOCALAPPDATA%\StreakDuo\cloudflared.exe" (
    echo.
    echo   Reusing the Cloudflare tunnel client...
    copy /Y "%LOCALAPPDATA%\StreakDuo\cloudflared.exe" "%CF%" >nul
  ) else (
    echo.
    echo   Downloading the Cloudflare tunnel client...
    curl.exe -L --fail --silent --show-error -o "%CF%" "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
    if errorlevel 1 (
      echo.
      echo   Download failed. Check your internet connection and try again.
      echo.
      pause
      exit /b 1
    )
  )
)

echo.
echo   Starting the public link...
echo   Keep this window open while you use the site.
echo   Press Ctrl+C to stop the public link.
echo.

"%CF%" tunnel --url http://127.0.0.1:8100 --no-autoupdate

echo.
echo   Public link stopped. Press any key to close this window.
pause >nul
