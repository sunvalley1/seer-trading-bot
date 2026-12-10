@echo off
rem "Approve Seer trades": shows the trades your Seer bot has waiting, asks you about each one, and sends the ones
rem you approve to your browser wallet, where you confirm them. Nothing is sent otherwise. (npm run approve)
title Approve Seer trades
cd /d "%~dp0.."
call npm run -s approve
echo.
pause
