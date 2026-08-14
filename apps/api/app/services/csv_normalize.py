"""Normalise real-world CSV bytes into a shape WEKA's CSV loader accepts.

WEKA's ``CSVLoader`` is strict: it assumes a comma delimiter, trips on
semicolon/tab-delimited files, BOMs, and carriage-return line endings, and treats a
bare apostrophe as a quote — so a value like ``'004`` (common in id columns of
public datasets) mis-tokenises the whole row. All of these are common in exported
spreadsheets and public datasets (e.g. the UCI Bank Marketing set is
``;``-delimited; many government CSVs use ``\\r`` line endings and ``'``-prefixed
codes). Rather than ask a novice to clean their file, we detect the delimiter and
re-emit a clean, comma-delimited, ``\\n``-terminated UTF-8 CSV with every field
double-quoted before handing it to weka-api. WEKA still strips the quotes and infers
numeric vs nominal types from the content, so quoting is safe for numeric columns.

This only touches ``.csv`` uploads; ``.arff`` is a self-describing format and is
passed through untouched. The transform is conservative: if anything looks wrong
(can't decode, can't parse, ragged output) we return the original bytes so weka-api
makes the final call and the existing error path still reports the real reason.
"""

from __future__ import annotations

import csv
import io

# Candidate field delimiters, in the order we'd guess when sniffing is ambiguous.
_CANDIDATE_DELIMITERS = ",;\t|"


def _decode(content: bytes) -> str | None:
    """Decode upload bytes, tolerating a BOM and falling back to latin-1.

    Returns None if the bytes are not text we can make sense of (caller then
    passes the raw bytes through unchanged)."""
    for encoding in ("utf-8-sig", "utf-8", "latin-1"):
        try:
            return content.decode(encoding)
        except UnicodeDecodeError:
            continue
    return None


def _detect_delimiter(text: str) -> str:
    """Best-effort delimiter detection from the first lines of the file.

    Uses ``csv.Sniffer`` first; on failure, falls back to the most frequent
    candidate in the header line, defaulting to a comma."""
    lines = text.splitlines()
    sample = "\n".join(lines[:20])
    try:
        return csv.Sniffer().sniff(sample, delimiters=_CANDIDATE_DELIMITERS).delimiter
    except csv.Error:
        header = lines[0] if lines else ""
        counts = {d: header.count(d) for d in _CANDIDATE_DELIMITERS}
        best = max(counts, key=lambda d: counts[d])
        return best if counts[best] > 0 else ","


def normalize_csv(content: bytes) -> bytes:
    """Return ``content`` rewritten as a clean comma-delimited UTF-8 CSV.

    Detects the delimiter, normalises line endings (``\\r``/``\\r\\n`` → ``\\n`` via
    the csv module's universal-newline reader), and double-quotes every field so
    WEKA never mistakes a leading apostrophe for a quote. Returns the original bytes
    unchanged if the file can't be decoded/parsed or the result is ragged (so we
    never make a parseable file worse)."""
    text = _decode(content)
    if text is None:
        return content

    delimiter = _detect_delimiter(text)

    try:
        rows = list(csv.reader(io.StringIO(text, newline=""), delimiter=delimiter))
    except csv.Error:
        return content

    # Drop fully empty trailing rows (a common artefact of trailing newlines).
    while rows and not any(cell.strip() for cell in rows[-1]):
        rows.pop()
    if not rows:
        return content

    # If re-emitting would already match the input (already comma, no \r), and the
    # rows are ragged, don't pretend we fixed it — let weka-api report the truth.
    widths = {len(r) for r in rows}
    if len(widths) != 1:
        return content

    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n", quoting=csv.QUOTE_ALL)
    writer.writerows(rows)
    return out.getvalue().encode("utf-8")
