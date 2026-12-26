@echo off
cd /d "%~dp0"
where py >nul 2>&1 || (echo Cai Python 3.12 x64 tai python.org truoc. & pause & exit /b 1)
if not exist .venv\Scripts\python.exe py -3.12 -m venv .venv || exit /b 1
.venv\Scripts\python.exe -m pip install -r requirements.txt || exit /b 1
.venv\Scripts\python.exe models.py || exit /b 1
.venv\Scripts\python.exe app.py --open
pause
