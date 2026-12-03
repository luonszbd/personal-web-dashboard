@echo off
setlocal
set "URL=http://127.0.0.1:8765/"
set "PY=C:\Users\33274\AppData\Local\Programs\Python\Python313\pythonw.exe"
set "DIR=E:\dashboard"

netstat -ano | findstr /C:":8765" | findstr /I "LISTENING" >nul
if errorlevel 1 (
  if exist "%PY%" (
    start "" "%PY%" "%DIR%\server.py" 8765
  ) else (
    start "" pythonw "%DIR%\server.py" 8765
  )
  timeout /t 1 /nobreak >nul
)

start "" "%URL%"
endlocal
