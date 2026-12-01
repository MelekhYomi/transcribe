# Building the one-click installer

Status: **not yet built or tested on Windows.** The client does not need Python to use the result.

## On a Windows 10 or 11 (64-bit) computer
1. Install Python 3.12 (python.org) and Inno Setup (jrsoftware.org/isdl.php).
   Check Inno Setup's licence terms for commercial use.
2. Open the app folder and run, in Command Prompt:
   - `installer\build.bat` for the small installer (internet needed on first transcription), or
   - `installer\build.bat offline` for the large installer with the Standard speech model inside.
3. Collect the setup file from the `release` folder.

The script stops if the tests or the packaged app's self-test fail.

## Without a Windows computer
Put this folder in a **private** GitHub repository, open Actions, choose **Build installer**,
then Run workflow. Download the result. This builds the small installer only.

## Before giving it to the client
Test on a computer that has never had Python:
- [ ] Setup installs without administrator rights
- [ ] Desktop icon opens the app
- [ ] A real recording transcribes (offline installer: with internet off)
- [ ] Word, PDF and text export work
- [ ] Installing again keeps earlier transcripts
- [ ] Uninstall removes the program and keeps transcripts

If it reports a missing DLL, install the Microsoft Visual C++ Redistributable (x64).
The installer is not code-signed, so Windows SmartScreen may warn before running it.
