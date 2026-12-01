"""Checks that a packaged build contains everything it needs. Writes selftest.log."""
import tempfile
import traceback
import wave
from pathlib import Path

from config import data_dir


def run():
    lines, ok = [], True

    def check(name, action):
        nonlocal ok
        try:
            lines.append(f"PASS {name} {action() or ''}".rstrip())
        except Exception:
            ok = False
            lines.append(f"FAIL {name}\n{traceback.format_exc()}")

    with tempfile.TemporaryDirectory() as temp:
        sound = Path(temp) / "silence.wav"
        with wave.open(str(sound), "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(16000)
            out.writeframes(b"\0\0" * 16000)

        def screens():
            from server import app
            client = app.test_client()
            for url in ("/", "/static/app.js", "/static/style.css"):
                response = client.get(url)
                assert response.status_code == 200, url
                response.close()

        def exports():
            import exporter
            for build, _ in exporter.FORMATS.values():
                assert build("<h1>Title</h1><p>Ọmọ <strong>ƙasa</strong></p>")

        def audio():
            from faster_whisper.audio import decode_audio
            assert len(decode_audio(str(sound))) == 16000

        def speech_filter():
            import numpy
            from faster_whisper.vad import get_speech_timestamps
            get_speech_timestamps(numpy.zeros(16000, dtype="float32"))

        def engine():
            import ctranslate2
            import waitress  # noqa: F401
            return ctranslate2.__version__

        def model():
            import transcriber
            if not transcriber.bundled_model(transcriber.MODELS["standard"]):
                return "(not bundled: downloads on first use)"
            segments, _ = transcriber.load_model("standard").transcribe(str(sound), language="en")
            list(segments)
            return "(bundled model ran)"

        for name, action in (("screens", screens), ("exports", exports), ("audio", audio),
                             ("speech filter", speech_filter), ("engine", engine), ("model", model)):
            check(name, action)

    report = "\n".join(lines + ["RESULT: " + ("PASS" if ok else "FAIL")])
    (data_dir() / "selftest.log").write_text(report, encoding="utf-8")
    print(report)
    return 0 if ok else 1
