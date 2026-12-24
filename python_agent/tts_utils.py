import re
from typing import List


_CODE_BLOCK_RE = re.compile(r"```[\s\S]*?```")
_JSON_OBJECT_RE = re.compile(r"\{[^{}]{12,}\}")
_OBJECT_ID_RE = re.compile(r"\b[0-9a-f]{24}\b", re.IGNORECASE)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_MARKDOWN_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]+\)")
_RUPEE_RE = re.compile(r"₹\s*([0-9][0-9,]*(?:\.[0-9]+)?)")
_PERCENT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*%")


def prepare_tts_text(raw_text: str, max_chars: int = 1500) -> str:
    """Sanitize and normalize assistant output for natural spoken TTS without touching visible UI text."""
    if not raw_text:
        return ""

    text = _CODE_BLOCK_RE.sub(" ", raw_text)
    text = _JSON_OBJECT_RE.sub(" ", text)
    text = _HTML_TAG_RE.sub(" ", text)
    text = _MARKDOWN_LINK_RE.sub(r"\1", text)
    text = _OBJECT_ID_RE.sub(" ", text)

    # Strip Markdown formatting characters
    text = re.sub(r"[`*_~#>|]", " ", text)
    text = re.sub(r"^\s*[-•]\s*", "", text, flags=re.MULTILINE)

    # Spoken format normalization
    def _rupee_repl(match: re.Match) -> str:
        num_str = match.group(1).replace(",", "")
        return f"{num_str} rupees"

    text = _RUPEE_RE.sub(_rupee_repl, text)
    text = _PERCENT_RE.sub(r"\1 percent", text)

    # Collapse whitespace
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > max_chars:
        cut = text[:max_chars]
        last_dot = max(cut.rfind(". "), cut.rfind("? "), cut.rfind("! "))
        if last_dot > max_chars // 2:
            text = cut[: last_dot + 1].strip()
        else:
            text = cut.rstrip() + "."
    return text


def split_tts_sentences(text: str, max_chunk_chars: int = 360) -> List[str]:
    """Split sanitized TTS text into ordered sentence-sized chunks."""
    clean = prepare_tts_text(text)
    if not clean:
        return []
    raw_sentences = re.split(r"(?<=[.!?])\s+", clean)
    chunks: List[str] = []
    current = ""
    for sent in raw_sentences:
        sent = sent.strip()
        if not sent:
            continue
        if len(current) + len(sent) + 1 <= max_chunk_chars:
            current = f"{current} {sent}".strip() if current else sent
        else:
            if current:
                chunks.append(current)
            if len(sent) <= max_chunk_chars:
                current = sent
            else:
                chunks.append(sent[:max_chunk_chars].strip())
                current = ""
    if current:
        chunks.append(current)
    return chunks
