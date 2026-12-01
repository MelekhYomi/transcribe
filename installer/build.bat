@echo off
rem Builds the installer. Usage: build.bat          (small, model downloads on first use)
rem                              build.bat offline  (large, speech model included)
setlocal
cd /d "%~dp0\.."
rem Locate a usable Python (3.11-3.14). Falls back to the py launcher's default.
if not defined PY (
  set "PY="
  for %%V in (3.12 3.11 3.13 3.14) do (
    if not defined PY py -%%V -c "import sys; sys.exit(0)" 2>nul && set "PY=py -%%V"
  )
  if not defined PY set "PY=py"
)
echo Using Python: %PY%
%PY% -m venv .buildenv || goto :failed
set "VPY=.buildenv\Scripts\python.exe"
%VPY% -m pip install --upgrade pip || goto :failed
%VPY% -m pip install -r requirements.txt -r installer\requirements-build.txt || goto :failed
%VPY% -m unittest discover tests || goto :failed
%VPY% -m PyInstaller --noconfirm --clean installer\transcribe.spec || goto :failed

set "MODELFLAG="
if /i "%~1"=="offline" (
  %VPY% installer\fetch_model.py build\models\large-v3-turbo || goto :failed
  set "MODELFLAG=/DBundleModel"
  xcopy /e /i /y /q build\models\large-v3-turbo dist\Transcribe\models\large-v3-turbo >nul || goto :failed
)

echo Checking the packaged app...
set "TRANSCRIBE_DATA=%CD%\build\selftest"
start "" /wait dist\Transcribe\Transcribe.exe --selftest
set "RESULT=%errorlevel%"
type build\selftest\selftest.log
if not "%RESULT%"=="0" goto :failed
rem The installer adds the model itself, so remove the test copy.
if exist dist\Transcribe\models rmdir /s /q dist\Transcribe\models

set "ISCC="
for %%P in ("%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe" "%ProgramFiles%\Inno Setup 6\ISCC.exe" "%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe" "%ProgramFiles(x86)%\Inno Setup 7\ISCC.exe" "%ProgramFiles%\Inno Setup 7\ISCC.exe" "%LOCALAPPDATA%\Programs\Inno Setup 7\ISCC.exe" "%USERPROFILE%\tools\InnoSetup7\ISCC.exe") do if exist %%P set "ISCC=%%~P"
if not defined ISCC (
  echo Inno Setup was not found. Install it from https://jrsoftware.org/isdl.php
  goto :failed
)
"%ISCC%" %MODELFLAG% installer\transcribe.iss || goto :failed
echo.
echo DONE. The installer is in the "release" folder.
exit /b 0
:failed
echo.
echo BUILD FAILED. Copy the messages above and send them for fixing.
exit /b 1
