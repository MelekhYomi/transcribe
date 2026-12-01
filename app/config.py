"""Where the app keeps its data, and the user's settings."""
import json
import os
import sys
import threading
from pathlib import Path

APP_VERSION = "0.2.0"
GITHUB_REPO = "MelekhYomi/transcribe"

_lock = threading.Lock()


def data_dir() -> Path:
    override = os.environ.get("TRANSCRIBE_DATA")
    if override:
        base = Path(override)
    elif sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "Transcribe"
    else:
        base = Path.home() / ".transcribe"
    base.mkdir(parents=True, exist_ok=True)
    return base


DEFAULTS = {
    "spelling": "British",
    "words": "",
    "device": "cpu",
    "ai_provider": "ollama",
    "ai_url": "http://127.0.0.1:11434",
    "ai_model": "llama3.1:8b",
    "ai_key": "",
}


def write_json(path: Path, value) -> None:
    """Write to a temporary file first so a power cut cannot leave half a file."""
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, path)


def load_settings() -> dict:
    path = data_dir() / "settings.json"
    saved = {}
    if path.exists():
        try:
            saved = json.loads(path.read_text(encoding="utf-8"))
        except ValueError:
            pass
    return {**DEFAULTS, **saved}


def save_settings(changes: dict) -> dict:
    with _lock:
        current = load_settings()
        old_url = current["ai_url"]
        for key in DEFAULTS:
            if key in changes and isinstance(changes[key], str):
                current[key] = changes[key].strip()
        # A saved key must never be sent to a different address than it was entered for.
        if current["ai_url"] != old_url and not changes.get("ai_key"):
            current["ai_key"] = ""
        if changes.get("clear_key"):
            current["ai_key"] = ""
        write_json(data_dir() / "settings.json", current)
        return current
