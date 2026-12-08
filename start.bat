@echo off
cd /d %~dp0
echo Installing npm deps...
call npm install
echo Installing Python deps...
py -m pip install -r requirements.txt
if errorlevel 1 pip install -r requirements.txt
set PORT=3000
set PYTHON_CMD=py
echo Starting server at http://localhost:3000 ...
start "" http://localhost:3000
node server.mjs
