@echo off
setlocal
cd /d "%~dp0"
echo Setting up Transcribe. This needs internet and may take a while.
where py >nul 2>nul
if errorlevel 1 (
  echo Python was not found. Install Python 3.12 from https://www.python.org/downloads/windows/
  goto :failed
)
if not exist ".venv\Scripts\python.exe" (
  py -3.12 -m venv .venv 2>nul || py -3.13 -m venv .venv 2>nul || py -3.11 -m venv .venv
)
if not exist ".venv\Scripts\python.exe" (
  echo Python 3.11, 3.12 or 3.13 is required.
  goto :failed
)
".venv\Scripts\python.exe" -m pip install --upgrade pip
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto :failed
echo Downloading the standard speech model (large file)...
".venv\Scripts\python.exe" app\download_model.py standard
if errorlevel 1 goto :failed
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop')+'\Transcribe.lnk'); $s.TargetPath=(Join-Path $PWD '.venv\Scripts\pythonw.exe'); $s.Arguments='app\server.py'; $s.WorkingDirectory=$PWD.Path; $s.Save()"
echo.
echo Done. Open "Transcribe" from the Desktop.
pause
exit /b 0
:failed
echo.
echo Setup did not finish. Take a photo of this window and send it to your provider.
pause
exit /b 1
