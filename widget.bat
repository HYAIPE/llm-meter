@echo off
where node >nul 2>nul || (
  echo Node.js was not found. Install it from https://nodejs.org and try again.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0widget\build.ps1"
if errorlevel 1 (
  echo Could not build the widget. If it is running, close it first.
  pause
  exit /b 1
)
start "" "%~dp0widget\LLM Meter.exe"
