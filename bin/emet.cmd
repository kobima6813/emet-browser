@echo off
node --experimental-vm-modules --no-warnings "%~dp0emet" %*
exit /b %errorlevel%
