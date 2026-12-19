"""Run with: python -m unittest discover tests. The speech model is replaced by a stand-in."""
import io
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

os.environ["TRANSCRIBE_DATA"] = tempfile.mkdtemp()
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))

import config, corrector, documents, exporter, server, store, summarizer, transcriber  # noqa: E402


class FakeModel:
    def transcribe(self, path, **options):
        segments = (SimpleNamespace(start=i * 3.0, end=i * 3.0 + 2.5, text=f" Sentence {i}.") for i in range(4))
        return segments, SimpleNamespace(duration=12.0)


real_load_model = transcriber.load_model
transcriber.load_model = lambda *a, **k: FakeModel()
HEAD = {"X-Token": server.TOKEN}


class AppTest(unittest.TestCase):
    def setUp(self):
        self.web = server.app.test_client()

    def make(self):
        r = self.web.post("/api/projects", headers=HEAD, data={
            "file": (io.BytesIO(b"audio"), "Meeting.mp3"), "language": "en", "quality": "standard"})
        self.assertEqual(r.status_code, 200, r.json)
        pid = r.json["id"]
        for _ in range(100):
            if store.get(pid)["status"] == "ready" and pid not in transcriber.jobs:
                return pid
            time.sleep(0.05)
        self.fail(store.get(pid))

    def test_flow_edit_retry_export(self):
        pid = self.make()
        url = f"/api/projects/{pid}/versions/1"
        self.assertIn("Sentence 3.", self.web.get(url, headers=HEAD).json["html"])
        edited = '<h1>Minutes</h1><p data-start="0.00"><b>Ọmọ</b> ƙasa ɓ</p><ul><li>one</li></ul>'
        self.assertEqual(self.web.put(url, headers=HEAD, json={"html": edited}).status_code, 200)
        for kind, magic in (("docx", b"PK"), ("pdf", b"%PDF"), ("txt", "﻿Minutes".encode())):
            r = self.web.get(f"{url}/export?format={kind}&timestamps=1", headers=HEAD)
            self.assertEqual(r.status_code, 200)
            self.assertTrue(r.data.startswith(magic), kind)
        original = self.web.get(f"{url}/export?format=txt&original=1", headers=HEAD).data
        self.assertIn(b"Sentence 0.", original)
        self.web.post(f"/api/projects/{pid}/retry", headers=HEAD, json={"quality": "higher"})
        for _ in range(100):
            if len(store.get(pid)["versions"]) == 2 and pid not in transcriber.jobs:
                break
            time.sleep(0.05)
        self.assertEqual(len(store.get(pid)["versions"]), 2)
        self.assertIn("Minutes", store.version(pid, 1)["html"])
        self.assertEqual(self.web.delete(f"/api/projects/{pid}", headers=HEAD).status_code, 200)

    def test_security(self):
        self.assertEqual(self.web.get("/api/projects").status_code, 403)
        self.assertEqual(self.web.get("/api/projects", headers=HEAD, base_url="http://evil.example").status_code, 403)
        dirty = '<p onclick="x()">a<script>bad()</script><img src=x onerror=y></p><a href="javascript:1">b</a>'
        self.assertEqual(documents.clean_html(dirty), "<p>a</p>b")
        self.assertEqual(self.web.get("/api/projects/not-an-id", headers=HEAD).status_code, 404)
        bad = self.web.post("/api/projects", headers=HEAD, data={"file": (io.BytesIO(b"x"), "a.exe")})
        self.assertEqual(bad.status_code, 400)

    def test_saved_key_is_hidden_and_not_moved(self):
        self.web.put("/api/settings", headers=HEAD, json={"ai_url": "https://one.example/v1", "ai_key": "secret"})
        shown = self.web.get("/api/settings", headers=HEAD).json
        self.assertTrue(shown["has_key"])
        self.assertNotIn("secret", json.dumps(shown))
        self.web.put("/api/settings", headers=HEAD, json={"ai_url": "https://two.example/v1"})
        self.assertEqual(config.load_settings()["ai_key"], "")

    def test_paragraphs(self):
        segments = [{"start": 0, "end": 1, "text": "Hello."}, {"start": 5, "end": 6, "text": "Later <b>."}]
        self.assertEqual(len(documents.paragraphs(segments)), 2)
        self.assertIn("&lt;b&gt;", documents.to_html(segments))

    def test_correction(self):
        def ask(system, user, settings):
            return '```json\n{"changes":[{"id":0,"text":"Please confirm."},{"id":99,"text":"x"}]}\n```'
        result = corrector.suggest("<p>Please confam.</p><p>Fine.</p>", config.load_settings(), ask=ask)
        self.assertEqual([c["id"] for c in result["suggestions"]], [0])
        self.assertIsNone(result["next"])
        with self.assertRaises(corrector.CorrectionError):
            corrector.parse_changes("sorry")

    def test_notes(self):
        asked = []

        def ask(system, user, settings):
            asked.append(user)
            return ('```json\n{"overview": "We planned the launch.", "sections": '
                    '[{"heading": "Launch", "bullets": ["Ship on Friday"]}], '
                    '"decisions": [{"decision": "Ship Friday", "aligned_on": "Team"}], '
                    '"next_steps": [{"task": "Write notes", "assignee": "Sam", "due": "Thursday"}]}\n```')
        notes = summarizer.summarize("<h1>Meeting</h1><p>We ship on Friday.</p>", config.load_settings(), ask=ask)
        self.assertEqual(notes["overview"], "We planned the launch.")
        self.assertEqual(notes["sections"][0]["heading"], "Launch")
        self.assertEqual(notes["decisions"][0]["aligned_on"], "Team")
        self.assertEqual(notes["next_steps"][0]["assignee"], "Sam")
        self.assertEqual(notes["details"], [])  # missing keys are filled in
        self.assertIn("We ship on Friday.", asked[0])  # the transcript reaches the model

        with self.assertRaises(corrector.CorrectionError):
            summarizer.summarize("<p>   </p>", config.load_settings(), ask=ask)
        with self.assertRaises(corrector.CorrectionError):
            summarizer.summarize("<p>Hello.</p>", config.load_settings(), ask=lambda *a: "no json here")

    def test_notes_end_to_end_over_http(self):
        """Drive the notes feature through real HTTP to an Ollama-shaped service."""
        import threading
        from http.server import BaseHTTPRequestHandler, HTTPServer

        received = {}

        class OllamaStub(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", 0))
                received["path"] = self.path
                received["body"] = json.loads(self.rfile.read(length))
                notes = {
                    "overview": "We agreed to ship on Friday.",
                    "sections": [{"heading": "Launch", "bullets": ["Ship on Friday"]}],
                    "decisions": [{"decision": "Ship Friday", "aligned_on": "Team"}],
                    "next_steps": [{"task": "Send notes", "assignee": "Ada", "due": "Monday"}],
                    "details": [{"topic": "Budget", "notes": "Approved."}],
                }
                payload = {"message": {"role": "assistant", "content": json.dumps(notes)}}
                data = json.dumps(payload).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *args):
                pass

        stub = HTTPServer(("127.0.0.1", 0), OllamaStub)
        threading.Thread(target=stub.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{stub.server_port}"
        try:
            # The same settings the Settings screen saves, pointed at the stub.
            saved = self.web.put("/api/settings", headers=HEAD, json={
                "device": "cpu", "spelling": "British", "words": "",
                "ai_provider": "ollama", "ai_url": base, "ai_model": "stub-model"})
            self.assertEqual(saved.status_code, 200, saved.json)

            # The Settings "Test AI connection" button.
            tested = self.web.post("/api/ai/test", headers=HEAD, json={})
            self.assertEqual(tested.status_code, 200, tested.json)
            self.assertTrue(tested.json["ok"])
            self.assertEqual(received["path"], "/api/chat")
            self.assertEqual(received["body"]["model"], "stub-model")

            # Generate notes for a real transcript version through the real model call.
            pid = self.make()
            url = f"/api/projects/{pid}/versions/1/notes"
            self.assertEqual(self.web.get(url, headers=HEAD).status_code, 404)
            made = self.web.post(url, headers=HEAD)
            self.assertEqual(made.status_code, 200, made.json)
            notes = made.json["notes"]
            self.assertEqual(notes["overview"], "We agreed to ship on Friday.")
            self.assertEqual(notes["decisions"][0]["aligned_on"], "Team")
            self.assertEqual(notes["next_steps"][0]["assignee"], "Ada")
            self.assertIn("Sentence 0.", json.dumps(received["body"]))  # transcript sent to model
            self.assertEqual(self.web.get(url, headers=HEAD).json["notes"], notes)  # stored

            # An unreachable service reports a clear error, not a crash.
            self.web.put("/api/settings", headers=HEAD, json={
                "ai_provider": "ollama", "ai_url": "http://127.0.0.1:1", "ai_model": "stub-model"})
            broken = self.web.post(url, headers=HEAD)
            self.assertEqual(broken.status_code, 502)
            self.assertIn("Could not reach the AI service", broken.json["error"])
        finally:
            stub.shutdown()
            stub.server_close()
            # Put the shared test settings back to defaults for the other tests.
            self.web.put("/api/settings", headers=HEAD, json={
                "device": "cpu", "spelling": "British", "words": "",
                "ai_provider": "ollama", "ai_url": "http://127.0.0.1:11434", "ai_model": "llama3.1:8b"})

    def test_bundled_model_failure_is_not_masked_by_download(self):
        from unittest import mock
        folder = Path(tempfile.mkdtemp())
        bundled = folder / "models" / "large-v3-turbo"
        bundled.mkdir(parents=True)
        (bundled / "model.bin").write_bytes(b"x")
        tried = []

        class OutOfMemory:
            def __init__(self, *args, **options):
                tried.append((args[0], options.get("local_files_only")))
                raise RuntimeError("mkl_malloc: failed to allocate memory")

        transcriber._loaded.clear()
        try:
            with mock.patch.object(sys, "executable", str(folder / "Transcribe.exe")), \
                 mock.patch("faster_whisper.WhisperModel", OutOfMemory):
                with self.assertRaises(RuntimeError) as caught:
                    real_load_model("standard")
            self.assertIn("could not be loaded", str(caught.exception))
            # Only the bundled path was tried, never a download.
            self.assertEqual(tried, [(str(bundled), True)])
        finally:
            transcriber._loaded.clear()


if __name__ == "__main__":
    unittest.main()
