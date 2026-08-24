@echo off
title Cryzon_Store Server v1.12.0
color 0A
echo.
echo ================================================
echo    Cryzon_Store v1.12.0 - Server Runner
echo ================================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo ERROR: Node.js is not installed!
    echo Download it from https://nodejs.org/
    pause
    exit
)

if not exist "node_modules" (
    echo Installing dependencies, please wait...
    call npm install
)

echo.
echo Starting server at http://localhost:3001
echo Owners: matin9091 / nik391 - any password (auto-becomes Owner)
echo Press Ctrl+C to stop
echo.

node server/server.js
pause
