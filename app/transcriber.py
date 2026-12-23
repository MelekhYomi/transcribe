"""Speech to text, one job at a time, with live progress, pause and cancel."""
import queue
import sys
import threading
import time
from pathlib import Path

import documents
import store
from config import data_dir, load_settings

MODELS = {"quick": "small", "standard": "large-v3-turbo", "higher": "large-v3"}
LANGUAGES = {
    "en": "English",
    "auto": "Detect automatically",
    "yo": "Yoruba",
    "ha": "Hausa",
    "fr": "French",
    "es": "Spanish",
    "de": "German",
    "zh": "Chinese",
    "ja": "Japanese",
    "ko": "Korean",
    "pt": "Portuguese",
    "ar": "Arabic",
    "ru": "Russian",
    "it": "Italian",
    "hi": "Hindi",
    "nl": "Dutch",
    "tr": "Turkish",
    "pl": "Polish",
    "id": "Indonesian",
    "vi": "Vietnamese",
    "sw": "Swahili",
}

_cuda_available = None


def cuda_available() -> bool:
    """Whether this computer actually has a usable CUDA device for ctranslate2."""
    global _cuda_available
    if _cuda_available is None:
        _cuda_available = False
        try:
            import ctranslate2
            count = getattr(ctranslate2, "get_cuda_device_count", None)
            if callable(count):
                _cuda_available = bool(count())
        except Exception:
            _cuda_available = False
    return _cuda_available


class Job:
    def __init__(self, pid, quality):
        self.pid, self.quality = pid, quality
        self.segments, self.cancelled = [], False
        self.running = threading.Event()
        self.running.set()
        self.started = None  # when the speech loop begins, for the time-left estimate


jobs = {}
_queue = queue.Queue()
_loaded = {}


def bundled_model(name):
    """A model placed beside the program by the installer, if there is one."""
    folder = Path(sys.executable).parent / "models" / name
    return str(folder) if (folder / "model.bin").exists() else None


def load_model(quality, device="cpu", announce=lambda text: None):
    """Use the copy on this computer; download it only if it is missing."""
    from faster_whisper import WhisperModel

    name = MODELS[quality]
    if device == "cuda" and not cuda_available():
        announce("CUDA was requested but no CUDA device was found; falling back to the processor.")
        device = "cpu"
    key = (name, device)
    if key not in _loaded:
        _loaded.clear()  # keep only one model in memory
        options = dict(device=device, compute_type="int8" if device == "cpu" else "default",
                       download_root=str(data_dir() / "models"))
        announce("Loading the speech model…")
        bundled = bundled_model(name)
        if bundled:
            # A copy came with the installer. If it cannot be loaded (for example not
            # enough memory), say so instead of quietly downloading another 1.5 GB.
            try:
                _loaded[key] = WhisperModel(bundled, local_files_only=True, **options)
            except Exception as error:
                raise RuntimeError(
                    f"The bundled speech model could not be loaded ({error}). "
                    "Close other programs to free memory, or reinstall Transcribe.") from error
            return _loaded[key]
        try:
            _loaded[key] = WhisperModel(name, local_files_only=True, **options)
        except Exception:
            # First-time download: retry with backoff in case of a network hiccup.
            delays = [2, 5, 10]  # seconds between attempts
            last_error = None
            for attempt, delay in enumerate(delays, 1):
                announce(f"Downloading the speech model (attempt {attempt} of {len(delays)})…")
                try:
                    _loaded[key] = WhisperModel(name, **options)
                    break
                except Exception as error:
                    last_error = error
                    if attempt < len(delays):
                        announce(f"Download failed, retrying in {delay}s…")
                        time.sleep(delay)
            else:
                announce("Model download failed. Check your internet connection.")
                raise last_error
    return _loaded[key]


def _run(job):
    pid = job.pid
    settings = load_settings()
    meta = store.update(pid, status="transcribing", progress=0, message="Preparing…")
    model = load_model(job.quality, settings["device"],
                       lambda text: store.update(pid, message=text))
    if job.cancelled:
        return
    store.update(pid, message="Reading the audio…")
    words = ", ".join(w.strip() for w in settings["words"].splitlines() if w.strip())
    segments, info = model.transcribe(
        str(store.folder(pid) / meta["audio"]),
        language=None if meta["language"] == "auto" else meta["language"],
        vad_filter=True,
        condition_on_previous_text=False,  # reduces repeated-sentence errors on long audio
        hotwords=words or None,
        word_timestamps=True,
    )
    store.update(pid, duration=info.duration, message="Transcribing…")
    job.started = time.time()
    for seg in segments:
        job.segments.append({
            "start": seg.start,
            "end": seg.end,
            "text": seg.text,
            "words": [{"start": w.start, "end": w.end, "word": w.word} for w in (getattr(seg, "words", None) or [])],
        })
        done = min(99, int(100 * seg.end / info.duration)) if info.duration else 0
        store.update(pid, progress=done)
        if not job.running.is_set():
            store.update(pid, status="paused", message="Paused")
            job.running.wait()
            if not job.cancelled:
                store.update(pid, status="transcribing", message="Transcribing…")
        if job.cancelled:
            return
    store.add_version(pid, job.segments, documents.to_html(job.segments), job.quality)
    empty = "" if job.segments else "No speech was found in this file."
    store.update(pid, status="ready", progress=100, message=empty)


def _worker():
    while True:
        job = _queue.get()
        try:
            if not job.cancelled:
                _run(job)
            if job.cancelled:
                store.update(job.pid, status="cancelled", message="Cancelled")
        except KeyError:
            pass  # project was deleted
        except Exception as error:
            try:
                store.update(job.pid, status="failed",
                             message=f"{type(error).__name__}: {error}"[:400])
            except KeyError:
                pass
        finally:
            if jobs.get(job.pid) is job:
                del jobs[job.pid]


def start(pid, quality):
    job = Job(pid, quality)
    jobs[pid] = job
    store.update(pid, status="queued", progress=0, quality=quality, message="Waiting to start…")
    _queue.put(job)


def pause(pid):
    if pid in jobs:
        jobs[pid].running.clear()


def resume(pid):
    if pid in jobs:
        jobs[pid].running.set()


def cancel(pid):
    job = jobs.get(pid)
    if job:
        job.cancelled = True
        job.running.set()
        store.update(pid, status="cancelled", message="Cancelled")


def recover():
    """Anything left unfinished when the app last closed can be run again."""
    for meta in store.listing():
        if meta["status"] in ("queued", "transcribing", "paused"):
            store.update(meta["id"], status="failed",
                         message="Interrupted when the app closed. Click Run again.")


threading.Thread(target=_worker, daemon=True).start()
