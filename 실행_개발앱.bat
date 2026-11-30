@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [오수처리시설 중앙관리 프로그램] 개발앱(Vite + Server + Electron)을 시작합니다...
call npm run dev:all
pause
