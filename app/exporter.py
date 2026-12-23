"""Export a transcript to Word, PDF or plain text."""
import io
import re
from pathlib import Path

from docx import Document
from fpdf import FPDF

from documents import blocks, clock

FONTS = Path(__file__).parent / "fonts"


def _prefix(block, timestamps, speakers=False):
    parts = []
    if speakers and block.get("speaker"):
        parts.append(block["speaker"])
    if timestamps and block["start"] is not None:
        parts.append(f"[{clock(block['start'])}]")
    return " ".join(parts) + " " if parts else ""


def to_txt(source, timestamps=False, speakers=False) -> bytes:
    lines, number, previous = [], 0, None
    for b in blocks(source):
        number = number + 1 if b["kind"] == "number" else 0
        mark = {"bullet": "- ", "number": f"{number}. "}.get(b["kind"], "")
        in_list = b["kind"] in ("bullet", "number")
        if lines and not (in_list and previous == b["kind"]):
            lines.append("")
        lines.append(mark + _prefix(b, timestamps, speakers) + "".join(r[0] for r in b["runs"]).strip())
        previous = b["kind"]
    # BOM and Windows line endings so Notepad shows accented letters correctly.
    return ("﻿" + "\r\n".join("\n".join(lines).split("\n")) + "\r\n").encode("utf-8")


def _xml_safe(text):
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", text)


def to_docx(source, timestamps=False, speakers=False) -> bytes:
    doc = Document()
    styles = {"h1": "Heading 1", "h2": "Heading 2", "bullet": "List Bullet", "number": "List Number"}
    for b in blocks(source):
        para = doc.add_paragraph(style=styles.get(b["kind"]))
        if _prefix(b, timestamps, speakers):
            para.add_run(_prefix(b, timestamps, speakers)).bold = bool(speakers and b.get("speaker"))
        for text, bold, italic, underline in b["runs"]:
            run = para.add_run(_xml_safe(text))
            run.bold, run.italic, run.underline = bold, italic, underline
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()


def to_pdf(source, timestamps=False, speakers=False) -> bytes:
    pdf = FPDF(format="A4")
    pdf.set_margins(20, 20, 20)
    pdf.set_auto_page_break(True, margin=20)
    for style, name in (("", ""), ("B", "-Bold"), ("I", "-Oblique"), ("BI", "-BoldOblique")):
        pdf.add_font("DejaVu", style, str(FONTS / f"DejaVuSans{name}.ttf"))
    pdf.add_page()
    number = 0
    for b in blocks(source):
        number = number + 1 if b["kind"] == "number" else 0
        size = {"h1": 16, "h2": 13}.get(b["kind"], 11)
        heading = b["kind"] in ("h1", "h2")
        indent = 6 if b["kind"] in ("bullet", "number") else 0
        pdf.set_left_margin(20 + indent)
        pdf.set_x(20 + indent)
        mark = {"bullet": "• ", "number": f"{number}. "}.get(b["kind"], "")
        line = size * 0.55
        pdf.set_font("DejaVu", "", size)
        if mark or _prefix(b, timestamps, speakers):
            pdf.write(line, mark + _prefix(b, timestamps, speakers))
        for text, bold, italic, underline in b["runs"]:
            style = ("B" if bold or heading else "") + ("I" if italic else "") + ("U" if underline else "")
            pdf.set_font("DejaVu", style, size)
            pdf.write(line, _xml_safe(text))
        pdf.ln(line + 3)
        pdf.set_left_margin(20)
    return bytes(pdf.output())


FORMATS = {
    "docx": (to_docx, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    "pdf": (to_pdf, "application/pdf"),
    "txt": (to_txt, "text/plain; charset=utf-8"),
}
