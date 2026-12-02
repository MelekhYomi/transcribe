"""AI note-taking. Summarizes a transcript into structured meeting notes."""
import json

from corrector import ask_model, CorrectionError
from documents import blocks

SUMMARIZE_PROMPT = """You are an expert meeting note-taker.
Read the following transcript and produce structured notes in JSON format only.

Return JSON with exactly these keys:
- "overview": A 2-4 sentence general overview of what the meeting was about.
- "sections": An array of objects, each with "heading" and "bullets" (array of short strings) covering the main topics discussed.
- "decisions": An array of objects with "decision" (string) and "aligned_on" (string, who agreed or "Team").
- "next_steps": An array of objects with "task" (string), "assignee" (string or "Unassigned"), and "due" (string or "Not specified").
- "details": An array of objects with "topic" (string) and "notes" (string, detailed discussion points).

Transcript:
{transcript}

Reply with JSON only. Do not include markdown code fences."""


def summarize(html, settings, ask=ask_model):
    """Turn a cleaned transcript HTML into structured notes."""
    # Reconstruct plain text from HTML blocks
    plain_parts = []
    for b in blocks(html):
        text = "".join(r[0] for r in b["runs"]).strip()
        if text:
            kind = b["kind"]
            prefix = {"bullet": "• ", "number": ""}.get(kind, "")
            plain_parts.append(f"{prefix}{text}")
    transcript = "\n".join(plain_parts)

    if not transcript.strip():
        raise CorrectionError("Nothing to summarize. The transcript is empty.")

    system = "You are an expert meeting note-taker. Reply with JSON only."
    user = SUMMARIZE_PROMPT.format(transcript=transcript)

    try:
        reply = ask(system, user, settings)
    except Exception as error:
        raise CorrectionError(f"Could not generate notes: {error}")

    # Extract JSON from the reply (strip code fences if present)
    text = (reply or "").strip()
    first = text.find("{")
    last = text.rfind("}")
    if first == -1 or last == -1 or last < first:
        raise CorrectionError("The AI did not return valid JSON notes.")
    try:
        notes = json.loads(text[first:last + 1])
    except (ValueError, TypeError) as error:
        raise CorrectionError(f"The AI reply was not valid JSON: {error}")

    # Normalize shape
    notes.setdefault("overview", "")
    notes.setdefault("sections", [])
    notes.setdefault("decisions", [])
    notes.setdefault("next_steps", [])
    notes.setdefault("details", [])
    return notes
