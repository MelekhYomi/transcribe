# Transcribe (version 0.2)

Turns audio into editable text on your own computer. No subscription.

## What you need
- Windows 10 or 11, 64-bit
- 8 GB RAM or more (use "Quick" accuracy on weaker computers)
- Several GB of free disk space
- Python 3.11, 3.12 or 3.13 from python.org
- Microsoft Visual C++ Redistributable (x64), if setup reports a missing DLL
- Internet for setup only

## Install
1. Unzip the folder somewhere permanent, for example `Documents\Transcribe`.
2. Double-click **Setup (run once).bat**.
3. Open **Transcribe** from the Desktop.

## Use
1. **New transcription:** choose a file, language and accuracy, then Start.
2. Watch the text appear. You can pause or cancel.
3. **Open in editor:** correct, format, find and replace, play the audio.
4. **AI correction** (optional, see below): accept or reject each suggestion.
5. **Export:** Word, PDF or text. Files go to your Downloads folder.

"Run again" makes a new version. Earlier versions are kept.

"Quick" and "Higher" accuracy each download their model the first time, so need internet once.

## AI correction (optional)
Transcription works without it. Choose one in Settings:
- **On this computer:** install Ollama (ollama.com), then run `ollama pull llama3.1:8b`.
  Free to run; 16 GB RAM advised.
- **Online:** enter the address, model name and key of an OpenAI-compatible service.
  Your transcript text is sent to that service, and it may charge you.
  The key is stored unencrypted in the settings file on this computer.

AI can be wrong. Check suggestions against the audio.

## Your files
Stored in `%LOCALAPPDATA%\Transcribe`. Back up the `projects` folder.
Errors are logged in `app.log` there.

## Limits of this version
- Igbo is not supported by the speech model. Yoruba and Hausa need testing on real audio.
- No speaker identification.
- Accuracy depends on the recording; important documents need human review.
- Closes itself about 10 minutes after its window is closed, if nothing is processing.
- A one-click installer can be built with `installer/BUILD.md`; it is not yet tested on Windows.
