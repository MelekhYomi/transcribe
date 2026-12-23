"""Turning speech segments into paragraphs, and keeping editor HTML clean."""
import html
import re
from html.parser import HTMLParser

BLOCKS = {"p", "h1", "h2", "li"}
INLINE = {"strong", "em", "u", "span"}
LISTS = {"ul", "ol"}
ALIASES = {"b": "strong", "i": "em", "div": "p", "h3": "h2"}
SKIP = {"script", "style", "template", "title"}


def clock(seconds: float) -> str:
    s = int(seconds)
    h, m, s = s // 3600, s % 3600 // 60, s % 60
    return f"{h}:{m:02}:{s:02}" if h else f"{m:02}:{s:02}"


def paragraphs(segments, pause=1.5, soft_limit=450, hard_limit=900):
    """Group segments: break on a long pause, or a sentence end once long enough."""
    out, current, start, last_end = [], "", 0.0, 0.0
    words = []
    for seg in segments:
        text = seg["text"].strip()
        if not text:
            continue
        ended = current.endswith((".", "?", "!"))
        if current and (
            seg["start"] - last_end > pause
            or (len(current) > soft_limit and ended)
            or len(current) > hard_limit
        ):
            out.append({"start": start, "text": current, "words": words})
            current = ""
            words = []
        if not current:
            start = seg["start"]
        current = f"{current} {text}".strip()
        words.extend(seg.get("words", []) or [])
        last_end = seg["end"]
    if current:
        out.append({"start": start, "text": current, "words": words})
    return out


def _render_words(paragraph) -> str:
    """Render a paragraph's text as per-word spans when word timestamps exist."""
    words = paragraph.get("words") or []
    if not words:
        return html.escape(paragraph["text"], quote=False)
    return "".join(
        f'<span data-start="{w["start"]:.2f}" data-end="{w["end"]:.2f}">'
        f'{html.escape(str(w["word"]), quote=False)}</span>'
        for w in words
    )


def to_html(segments) -> str:
    return "".join(
        f'<p data-start="{p["start"]:.2f}">{_render_words(p)}</p>'
        for p in paragraphs(segments)
    ) or "<p><br></p>"


class _Cleaner(HTMLParser):
    """Keeps only the tags the editor supports. All other attributes are dropped."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.stack, self.skip = [], [], 0

    def handle_starttag(self, tag, attrs):
        tag = ALIASES.get(tag, tag)
        if tag in SKIP:
            self.skip += 1
            return
        if self.skip:
            return
        if tag == "br":
            self.out.append("<br>")
        elif tag in BLOCKS | INLINE | LISTS:
            extra = ""
            attrs_dict = dict(attrs)
            start = attrs_dict.get("data-start") or ""
            end = attrs_dict.get("data-end") or ""
            if tag in BLOCKS:
                parts = []
                if re.fullmatch(r"\d{1,7}(\.\d+)?", start):
                    parts.append(f'data-start="{start}"')
                speaker = (attrs_dict.get("data-speaker") or "").strip()
                if speaker:
                    parts.append(f'data-speaker="{html.escape(speaker, quote=False)}"')
                if parts:
                    extra = " " + " ".join(parts)
            elif tag == "span":
                parts = []
                if re.fullmatch(r"\d{1,7}(\.\d+)?", start):
                    parts.append(f'data-start="{start}"')
                if re.fullmatch(r"\d{1,7}(\.\d+)?", end):
                    parts.append(f'data-end="{end}"')
                if parts:
                    extra = " " + " ".join(parts)
            self.out.append(f"<{tag}{extra}>")
            self.stack.append(tag)

    def handle_endtag(self, tag):
        tag = ALIASES.get(tag, tag)
        if tag in SKIP:
            self.skip = max(0, self.skip - 1)
            return
        if self.skip or tag not in self.stack:
            return
        while self.stack:
            top = self.stack.pop()
            self.out.append(f"</{top}>")
            if top == tag:
                break

    def handle_data(self, data):
        if not self.skip:
            self.out.append(html.escape(data, quote=False))


def clean_html(source: str) -> str:
    cleaner = _Cleaner()
    cleaner.feed(source)
    cleaner.close()
    while cleaner.stack:
        cleaner.out.append(f"</{cleaner.stack.pop()}>")
    return "".join(cleaner.out)


class _Blocks(HTMLParser):
    """Flattens clean HTML into blocks of formatted runs, for export."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.blocks, self.current, self.lists = [], None, []
        self.style = {"strong": 0, "em": 0, "u": 0}

    def _open(self, kind, start=None, speaker=""):
        self._close()
        self.current = {"kind": kind, "start": start, "speaker": speaker, "runs": []}

    def _close(self):
        if self.current and "".join(r[0] for r in self.current["runs"]).strip():
            self.blocks.append(self.current)
        self.current = None

    def handle_starttag(self, tag, attrs):
        found = dict(attrs)
        start = found.get("data-start")
        start = float(start) if start else None
        speaker = (found.get("data-speaker") or "").strip()
        if tag in LISTS:
            self._close()
            self.lists.append("number" if tag == "ol" else "bullet")
        elif tag == "li":
            self._open(self.lists[-1] if self.lists else "bullet", start, speaker)
        elif tag in BLOCKS:
            # A paragraph inside a list item stays part of that item.
            if not (self.current and self.current["kind"] in ("bullet", "number")):
                self._open(tag, start, speaker)
        elif tag in self.style:
            self.style[tag] += 1
        elif tag == "br" and self.current:
            self.handle_data("\n")

    def handle_endtag(self, tag):
        if tag in LISTS:
            self._close()
            if self.lists:
                self.lists.pop()
        elif tag == "li":
            self._close()
        elif tag in BLOCKS:
            if self.current and self.current["kind"] == tag:
                self._close()
        elif tag in self.style:
            self.style[tag] = max(0, self.style[tag] - 1)

    def handle_data(self, data):
        if not self.current:
            if not data.strip():
                return
            self._open(self.lists[-1] if self.lists else "p")
        flags = tuple(self.style[t] > 0 for t in ("strong", "em", "u"))
        self.current["runs"].append((data, *flags))


def blocks(source: str):
    parser = _Blocks()
    parser.feed(clean_html(source))
    parser.close()
    parser._close()
    return parser.blocks
