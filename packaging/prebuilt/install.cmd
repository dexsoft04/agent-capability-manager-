@echo off
node.exe "%~dp0install.mjs" %*
exit /b %ERRORLEVEL%
