@echo off
rem band hero - start-windows.bat
rem Serves the game on http://127.0.0.1:8080/ and opens the browser.
rem Double-click this file. Keep the window open while playing.
setlocal
cd /d "%~dp0"
title BAND HERO - local server
echo.
echo  BAND HERO - local server
echo  Keep this window open while you play. Close it to stop the game.
echo.

rem This file must stay in the folder that holds index.html.
if not exist "%~dp0index.html" goto wrong_folder
if not exist "%~dp0js\songs.js" goto wrong_folder

rem Pick whatever runtime this PC has: Python, then Node, then PowerShell.
python --version >nul 2>nul
if not errorlevel 1 goto use_python
py --version >nul 2>nul
if not errorlevel 1 goto use_py
node --version >nul 2>nul
if not errorlevel 1 goto use_node
goto use_powershell

:use_python
call :open_browser
python -m http.server 8080 --bind 127.0.0.1
if errorlevel 1 goto failed
goto done

:use_py
call :open_browser
py -3 -m http.server 8080 --bind 127.0.0.1
if errorlevel 1 goto failed
goto done

:use_node
call :open_browser
node "%~dp0tools\serve.js" 8080
if errorlevel 1 goto failed
goto done

:use_powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\serve.ps1"
if errorlevel 1 goto failed
goto done

:open_browser
rem Give the server a moment, then open the game in the default browser.
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 1200; Start-Process 'http://127.0.0.1:8080/'"
exit /b 0

:wrong_folder
echo  This launcher is not inside the game folder.
echo  It must sit next to index.html.
echo.
echo  What to do: download the whole repository ZIP, extract ALL files,
echo  and only then double-click start-windows.bat in the extracted folder.
echo  Opening only this .bat (for example from the Downloads folder, or in a
echo  browser tab) serves an empty directory and the game will not start.
echo.
goto done

:failed
echo.
echo Could not start the local server.
echo If port 8080 is already busy, close the other server window and try again.
echo Otherwise install Python 3 or Node.js, or publish the folder with GitHub Pages
echo (Settings -^> Pages -^> Deploy from a branch).
echo Do not open index.html directly as a file: the built-in recordings
echo will not load and the tracks in assets\music will stay silent.

:done
echo.
echo Server stopped. Press any key to close this window.
pause >nul
