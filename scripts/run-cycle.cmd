@echo off
rem What the scheduled task runs (scripts\schedule.ps1): whatever the current cycle of this bot still lacks
rem (src\cycle.ts). A cycle is one research pass; then, in budget mode, its trades are sent within your limits, and
rem in approve mode you get a notification instead. Every day has two cycles (CYCLE_STARTS in .env); the task
rem starts this at each and again every 30 minutes until the next, so a pass lost to sleep or a reboot is redone.
rem It runs through "conhost --headless", so no window opens. Output goes to .passes\scheduler.log; a run that
rem finds the cycle complete writes nothing.
cd /d "%~dp0.."
if not exist ".passes" mkdir ".passes"
call npm run -s cycle -- --execute >> ".passes\scheduler.log" 2>&1
