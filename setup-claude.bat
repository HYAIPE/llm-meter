@echo off
where node >nul 2>nul || (
  echo Node.js was not found. Install it from https://nodejs.org and try again.
  pause
  exit /b 1
)
node "%~dp0lib\setup.mjs" %*
pause
