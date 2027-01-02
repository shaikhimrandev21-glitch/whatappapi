@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20 or newer is required. Install Node.js, then run this file again.
  pause
  exit /b 1
)

node -p "Number(process.versions.node.split('.')[0]) >= 20" | findstr /i "true" >nul
if errorlevel 1 (
  echo Node.js 20 or newer is required. Update Node.js, then run this file again.
  pause
  exit /b 1
)

if not exist "node_modules\@whiskeysockets\baileys" (
  echo Installing the local WhatsApp dependencies. This is needed only the first time.
  call npm install
  if errorlevel 1 (
    echo Dependency installation failed. Check your internet connection and Node.js version.
    pause
    exit /b 1
  )
)

echo.
echo After the server starts, open http://127.0.0.1:3210 in your browser.
call npm start
pause

