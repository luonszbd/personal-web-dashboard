@echo off
rem Public tunnel for phone access on any network (no LAN needed).
rem Requires server running (start-mobile.bat). URL is random per start.
cd /d "%~dp0"
if not exist ".workbuddy\tools\cloudflared.exe" (
  echo cloudflared.exe missing in .workbuddy\tools\
  pause
  exit /b 1
)
start "" /b .workbuddy\tools\cloudflared.exe tunnel --url http://127.0.0.1:8765 --no-autoupdate --protocol http2 > ".workbuddy\tunnel.log" 2>&1
echo Tunnel starting, URL will appear in .workbuddy\tunnel.log in ~10s:
findstr /C:"trycloudflare.com" ".workbuddy\tunnel.log"
