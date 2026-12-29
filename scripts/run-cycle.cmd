@echo off
rem What the scheduled task runs (scripts\schedule.ps1): whatever the current cycle of this bot still lacks
rem (src\cycle.ts). In a cycle every agent looks at its markets once; then, in budget mode, its trades are sent within
rem your limits, and in approve mode you get a notification instead. A cycle begins at each time in CYCLE_STARTS (.env);
rem the task starts this then and again every 30 minutes until the next, so a run lost to sleep or a reboot is redone.
rem It runs through "conhost --headless", so no window opens. Output goes to .passes\scheduler.log; a run that finds
rem nothing to do writes nothing.
rem
rem %1 is the Node that `npm start` ran with. A scheduled task has only the lasting PATH, and Node is not always on it;
rem the programs installed with it (claude, codex) are in the same folder.
setlocal
cd /d "%~dp0.."
set "NODE=node"
if not "%~1"=="" if exist "%~1" set "NODE=%~1"
if not "%NODE%"=="node" for %%I in ("%NODE%") do set "PATH=%PATH%;%%~dpI"
if not exist ".passes" mkdir ".passes"
rem a year of half-hourly runs must not fill the disk: past 20 MB the log starts again, and the one before is kept
for %%I in (".passes\scheduler.log") do if %%~zI GTR 20000000 move /y ".passes\scheduler.log" ".passes\scheduler-before.log" >nul
rem Not through npm: Windows then has three processes fewer to start, and each of them can be refused (0xC0000142)
"%NODE%" node_modules\tsx\dist\cli.mjs src\cycle.ts --execute --scheduled >> ".passes\scheduler.log" 2>&1
