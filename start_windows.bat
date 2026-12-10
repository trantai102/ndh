@echo off
title Viettel NDH - Auto Reader Server
echo ==========================================
echo  KHOI DONG WEB DOC TIN TU DONG VIETTEL
echo ==========================================
if not exist node_modules (
  echo Dang cai dat thu vien lan dau...
  call npm install
)
echo Dang chay server tai http://localhost:3000
call npm start
pause
