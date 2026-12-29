@echo off
chcp 65001 >nul
cd /d "%~dp0"
title ERP
where node >nul 2>nul || (echo Please install Node.js 24 or newer: https://nodejs.org & pause & exit /b 1)
if not exist node_modules call npm install || (pause & exit /b 1)
call npm run factory -- --open
if errorlevel 1 pause
