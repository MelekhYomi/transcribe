"""Transcribe: a local app. It listens only on this computer."""
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

from flask import Flask, Response, abort, jsonify, request, send_file

import corrector
import documents
import exporter
import store
import summarizer
import transcriber
import config
from config import data_dir, load_settings, save_settings

STATIC = Path(__file__).parent / "static"
EXTENSIONS = {".mp3", ".wav", ".m4a", ".mp4", ".ogg", ".flac", ".aac", ".webm"}
TOKEN = secrets.token_urlsafe(32)
last_seen = [time.time()]

app = Flask(__name__, static_folder=str(STATIC), static_url_path="/static")
app.config["MAX_CONTENT_LENGTH"] = 4 * 1024 ** 3


@app.before_request
def guard():
    """Stops other websites open in the browser from reaching the user's transcripts."""
    host = request.host.split(":")[0]
    if host not in ("127.0.0.1", "localhost"):
        abort(403)
    if request.path.startswith("/api/"):
        supplied = request.headers.get("X-Token") or request.args.get("token") or ""
        if not secrets.compare_digest(supplied.encode(), TOKEN.encode()):
            abort(403)
        last_seen[0] = time.time()


@app.after_request
def headers(response):
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'")
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cache-Control"] = "no-store"
    return response


@app.errorhandler(KeyError)
def missing(_error):
    return jsonify(error="That transcript was not found."), 404


@app.get("/")
def index():
    page = (STATIC / "index.html").read_text(encoding="utf-8").replace("__TOKEN__", TOKEN)
    return Response(page, mimetype="text/html")


@app.get("/ping")
def ping():
    return "transcribe"


@app.get("/api/projects")
def projects():
    return jsonify(projects=store.listing(), languages=transcriber.LANGUAGES)


@app.post("/api/projects")
def upload():
    file = request.files.get("file")
    if not file or not file.filename:
        return jsonify(error="Choose an audio or video file."), 400
    original = re.split(r"[\\/]", file.filename)[-1]
    stem, extension = os.path.splitext(original)
    if extension.lower() not in EXTENSIONS:
        return jsonify(error="Use MP3, WAV, M4A, MP4, OGG, FLAC, AAC or WEBM."), 400
    language = request.form.get("language", "en")
    quality = request.form.get("quality", "standard")
    if language not in transcriber.LANGUAGES or quality not in transcriber.MODELS:
        return jsonify(error="Unknown language or accuracy setting."), 400
    meta = store.create(stem[:120] or "Recording", extension.lower(), language, quality)
    try:
        file.save(store.folder(meta["id"]) / meta["audio"])
    except OSError:
        store.delete(meta["id"])
        return jsonify(error="Could not save the file. Check free disk space."), 507
    transcriber.start(meta["id"], quality)
    return jsonify(id=meta["id"])


@app.get("/api/projects/<pid>")
def project(pid):
    meta = store.get(pid)
    job = transcriber.jobs.get(pid)
    since = request.args.get("since", 0, type=int)
    segments = list(job.segments) if job else []
    live = segments[max(0, since):]
    view = dict(meta)
    # Estimated time left, from how much audio has been transcribed since the job started.
    if job is not None and segments and getattr(job, "started", None) and meta.get("duration"):
        processed = float(segments[-1]["end"])
        elapsed = time.time() - job.started
        view["processed"] = min(processed, meta["duration"])
        if meta.get("status") == "transcribing" and processed > 0 and elapsed > 0.5:
            rate = processed / elapsed
            if rate > 0:
                view["eta"] = max(0.0, (meta["duration"] - processed) / rate)
    return jsonify(project=view, segments=live)


@app.delete("/api/projects/<pid>")
def remove(pid):
    if pid in transcriber.jobs:
        return jsonify(error="Cancel the transcription before deleting it."), 409
    store.delete(pid)
    return jsonify(ok=True)


@app.post("/api/projects/<pid>/<action>")
def control(pid, action):
    meta = store.get(pid)
    if action == "pause":
        transcriber.pause(pid)
    elif action == "resume":
        transcriber.resume(pid)
    elif action == "cancel":
        transcriber.cancel(pid)
    elif action == "retry":
        if pid in transcriber.jobs:
            return jsonify(error="This file is already being processed."), 409
        quality = (request.get_json(silent=True) or {}).get("quality", meta["quality"])
        if quality not in transcriber.MODELS:
            return jsonify(error="Unknown accuracy setting."), 400
        transcriber.start(pid, quality)
    else:
        abort(404)
    return jsonify(ok=True)


@app.post("/api/batch/retry")
def batch_retry():
    """Re-run several projects at once. Skips any that are already processing."""
    body = request.get_json(silent=True) or {}
    ids = body.get("ids", [])
    if not isinstance(ids, list):
        return jsonify(error="Expected a list of project IDs."), 400
    results = []
    for pid in ids:
        if pid in transcriber.jobs:
            results.append({"id": pid, "ok": False, "skipped": True,
                            "reason": "Already processing"})
            continue
        try:
            meta = store.get(pid)
        except KeyError:
            results.append({"id": pid, "ok": False, "skipped": False,
                            "reason": "Project not found"})
            continue
        quality = meta.get("quality", "standard")
        if quality not in transcriber.MODELS:
            quality = "standard"
        transcriber.start(pid, quality)
        results.append({"id": pid, "ok": True})
    return jsonify(results=results)


@app.get("/api/projects/<pid>/audio")
def audio(pid):
    meta = store.get(pid)
    return send_file(store.folder(pid) / meta["audio"], conditional=True)


@app.get("/api/projects/<pid>/versions/<int:number>")
def read_version(pid, number):
    data = store.version(pid, number)
    return jsonify(html=data["html"], original=data["original"])


@app.put("/api/projects/<pid>/versions/<int:number>")
def write_version(pid, number):
    body = request.get_json(silent=True) or {}
    if not isinstance(body.get("html"), str):
        return jsonify(error="Nothing to save."), 400
    store.save_html(pid, number, documents.clean_html(body["html"]))
    return jsonify(ok=True)


@app.get("/api/projects/<pid>/versions/<int:number>/notes")
def read_notes(pid, number):
    try:
        notes = store.get_notes(pid, number)
    except KeyError:
        return jsonify(error="No notes have been generated for this version."), 404
    return jsonify(notes=notes)


@app.post("/api/projects/<pid>/versions/<int:number>/notes")
def generate_notes(pid, number):
    """Generate AI notes from a transcript version."""
    data = store.version(pid, number)
    settings = load_settings()
    try:
        notes = summarizer.summarize(data["html"], settings)
    except summarizer.CorrectionError as error:
        return jsonify(error=str(error)), 502
    store.save_notes(pid, number, notes)
    return jsonify(notes=notes)


@app.post("/api/projects/<pid>/versions/<int:number>/suggest")
def suggestions(pid, number):
    data = store.version(pid, number)
    offset = (request.get_json(silent=True) or {}).get("offset", 0)
    try:
        return jsonify(corrector.suggest(data["html"], load_settings(), int(offset)))
    except corrector.CorrectionError as error:
        return jsonify(error=str(error)), 502


@app.get("/api/projects/<pid>/versions/<int:number>/export")
def export(pid, number):
    meta = store.get(pid)
    kind = request.args.get("format", "docx")
    if kind not in exporter.FORMATS:
        abort(400)
    build, mime = exporter.FORMATS[kind]
    data = store.version(pid, number)
    source = data["original"] if request.args.get("original") == "1" else data["html"]
    content = build(source, request.args.get("timestamps") == "1", request.args.get("speakers") == "1")
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", request.args.get("name") or meta["name"])[:120]
    import io
    return send_file(io.BytesIO(content), mimetype=mime, as_attachment=True,
                     download_name=f"{name.strip(' .') or 'transcript'}.{kind}")


@app.get("/api/search")
def search():
    """Case-insensitive search across every project version's transcript text."""
    q = request.args.get("q", "").strip()
    if not q:
        return jsonify(query=q, results=[])
    pattern = re.compile(re.escape(q), re.IGNORECASE)
    results = []
    for meta in store.listing():
        pid = meta["id"]
        version_matches = []
        for v in meta.get("versions", []):
            data = store.version(pid, v["n"])
            blocks = documents.blocks(data["html"])
            paragraph_matches = []
            for bi, b in enumerate(blocks):
                plain = "".join(r[0] for r in b["runs"])
                m = pattern.search(plain)
                if not m:
                    continue
                start = max(0, m.start() - 60)
                end = min(len(plain), m.end() + 60)
                snippet = plain[start:end]
                snippet = pattern.sub(lambda mm: f"<mark>{mm.group(0)}</mark>", snippet)
                if start > 0:
                    snippet = "…" + snippet
                if end < len(plain):
                    snippet = snippet + "…"
                paragraph_matches.append({"paragraph": bi, "snippet": snippet})
            if paragraph_matches:
                version_matches.append({
                    "version": v["n"],
                    "quality": v["quality"],
                    "matches": paragraph_matches,
                })
        if version_matches:
            results.append({
                "pid": pid,
                "name": meta["name"],
                "versions": version_matches,
            })
    return jsonify(query=q, results=results)


def public_settings(settings):
    return {**settings, "ai_key": "", "has_key": bool(settings["ai_key"])}


@app.get("/api/settings")
def get_settings():
    return jsonify(public_settings(load_settings()))


@app.put("/api/settings")
def put_settings():
    body = request.get_json(silent=True) or {}
    if body.get("ai_provider") not in (None, "ollama", "online"):
        return jsonify(error="Unknown AI option."), 400
    if body.get("device") not in (None, "cpu", "cuda"):
        return jsonify(error="Unknown processor option."), 400
    if not body.get("ai_key"):
        body.pop("ai_key", None)  # blank box means "keep the saved key"
    return jsonify(public_settings(save_settings(body)))


@app.post("/api/ai/test")
def test_ai():
    """Send a tiny request to the configured AI service so the user can check it works."""
    settings = load_settings()
    try:
        reply = corrector.ask_model(
            "You are a connection test. Reply with JSON only.",
            'Reply with exactly {"ok": true}.', settings)
    except corrector.CorrectionError as error:
        return jsonify(ok=False, error=str(error)), 502
    return jsonify(ok=True, provider=settings["ai_provider"],
                   model=settings["ai_model"], reply=(reply or "").strip()[:200])


@app.get("/api/updates/check")
def check_updates():
    """Check GitHub for a newer release than the running version."""
    try:
        url = f"https://api.github.com/repos/{config.GITHUB_REPO}/releases/latest"
        req = urllib.request.Request(url, headers={"User-Agent": "Transcribe"})
        with urllib.request.urlopen(req, timeout=10) as response:
            data = json.load(response)
        latest = data.get("tag_name", "").lstrip("v")
        assets = data.get("assets", [])
        download_url = None
        for asset in assets:
            name = asset.get("name", "").lower()
            if name.endswith(".exe") and "setup" in name:
                download_url = asset.get("browser_download_url")
                break
        return jsonify({
            "current": config.APP_VERSION,
            "latest": latest or config.APP_VERSION,
            "update_available": latest and latest != config.APP_VERSION,
            "download_url": download_url,
            "release_url": data.get("html_url"),
            "notes": data.get("body", ""),
        })
    except Exception as error:
        return jsonify(error=f"Could not check for updates: {error}"), 502


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def open_window(url):
    """Open as an app-style window in Edge or Chrome when available."""
    candidates = [shutil.which("msedge"), shutil.which("chrome")]
    for base in ("PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA"):
        folder = os.environ.get(base)
        if folder:
            candidates += [os.path.join(folder, r"Microsoft\Edge\Application\msedge.exe"),
                           os.path.join(folder, r"Google\Chrome\Application\chrome.exe")]
    for path in candidates:
        if path and os.path.exists(path):
            subprocess.Popen([path, f"--app={url}"])
            return
    webbrowser.open(url)


def close_when_unused(idle_seconds=600):
    """Exit once the window has been closed for a while and nothing is processing."""
    while True:
        time.sleep(30)
        if not transcriber.jobs and time.time() - last_seen[0] > idle_seconds:
            os._exit(0)


def main():
    running = data_dir() / "running.json"
    try:  # already open? just show it
        port = json.loads(running.read_text())["port"]
        url = f"http://127.0.0.1:{port}/"
        if urllib.request.urlopen(url + "ping", timeout=2).read() == b"transcribe":
            open_window(url)
            return
    except (OSError, ValueError, KeyError):
        pass
    from waitress import serve

    port = int(os.environ.get("TRANSCRIBE_PORT") or free_port())
    url = f"http://127.0.0.1:{port}/"
    running.write_text(json.dumps({"port": port}))
    transcriber.recover()
    if "--no-window" not in sys.argv:
        threading.Timer(1.0, open_window, [url]).start()
        threading.Thread(target=close_when_unused, daemon=True).start()
    serve(app, host="127.0.0.1", port=port, threads=8,
          max_request_body_size=app.config["MAX_CONTENT_LENGTH"])


if __name__ == "__main__":
    # pythonw.exe has no console, so send messages to a log file instead.
    if sys.stdout is None or sys.stderr is None:
        sys.stdout = sys.stderr = open(data_dir() / "app.log", "a", encoding="utf-8")
    if "--selftest" in sys.argv:
        import selftest
        sys.exit(selftest.run())
    main()
