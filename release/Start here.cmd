@echo off
title Drift
cd /d "%~dp0"
set "PATH=%~dp0;%PATH%"
drift
echo.
echo Try this:  drift build engine.drift
echo.
cmd /k
