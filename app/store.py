"""Saved transcripts. Each project is a folder: meta.json, the audio, and versions."""
import json
import re
import shutil
import threading
import time
import uuid

from config import data_dir, write_json

lock = threading.RLock()
ID = re.compile(r"[0-9a-f]{32}")


def root():
    path = data_dir() / "projects"
    path.mkdir(exist_ok=True)
    return path


def folder(pid):
    if not ID.fullmatch(pid or ""):
        raise KeyError(pid)
    path = root() / pid
    if not (path / "meta.json").exists():
        raise KeyError(pid)
    return path


def create(name, extension, language, quality):
    pid = uuid.uuid4().hex
    path = root() / pid
    path.mkdir()
    meta = {
        "id": pid, "name": name, "audio": f"audio{extension}", "language": language,
        "quality": quality, "created": time.time(), "status": "queued", "progress": 0,
        "duration": 0, "message": "", "versions": [],
    }
    write_json(path / "meta.json", meta)
    return meta


def get(pid):
    with lock:
        return json.loads((folder(pid) / "meta.json").read_text(encoding="utf-8"))


def update(pid, **changes):
    with lock:
        meta = get(pid)
        meta.update(changes)
        write_json(folder(pid) / "meta.json", meta)
        return meta


def listing():
    found = []
    for path in root().iterdir():
        try:
            found.append(get(path.name))
        except (KeyError, ValueError, OSError):
            continue
    return sorted(found, key=lambda m: m["created"], reverse=True)


def add_version(pid, segments, html, quality):
    """A new run never overwrites an earlier one."""
    with lock:
        meta = get(pid)
        number = len(meta["versions"]) + 1
        # 'original' is written once and never changed by editing.
        write_json(folder(pid) / f"v{number}.json",
                   {"segments": segments, "original": html, "html": html})
        meta["versions"].append({"n": number, "quality": quality, "created": time.time()})
        write_json(folder(pid) / "meta.json", meta)
        return number


def version(pid, number):
    path = folder(pid) / f"v{int(number)}.json"
    if not path.exists():
        raise KeyError(number)
    return json.loads(path.read_text(encoding="utf-8"))


def save_html(pid, number, html):
    with lock:
        data = version(pid, number)
        data["html"] = html
        write_json(folder(pid) / f"v{int(number)}.json", data)


def notes_path(pid, number):
    return folder(pid) / f"v{int(number)}.notes.json"


def save_notes(pid, number, notes):
    with lock:
        write_json(notes_path(pid, number), notes)
        return notes


def get_notes(pid, number):
    path = notes_path(pid, number)
    if not path.exists():
        raise KeyError(number)
    with lock:
        return json.loads(path.read_text(encoding="utf-8"))


def delete(pid):
    with lock:
        shutil.rmtree(folder(pid))
