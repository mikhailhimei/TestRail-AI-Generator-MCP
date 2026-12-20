@echo off
node "%~dp0start.mjs" %*
if errorlevel 1 pause
