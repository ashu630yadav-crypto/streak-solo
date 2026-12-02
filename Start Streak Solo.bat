@echo off
chcp 65001 >nul
title Streak Solo
cd /d "%~dp0"

echo.
echo   Starting Streak Solo...
echo.

python server.py

echo.
echo   Server stopped. Press any key to close this window.
pause >nul
