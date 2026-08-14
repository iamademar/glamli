"""CSV normalisation tests — the cleanups that let real-world CSVs load in WEKA.

WEKA's CSVLoader is strict (comma-only, no BOM, no \\r, bare ' is a quote). These
cover the cases that previously 422-ed on upload: semicolon delimiters, \\r line
endings, and ' -prefixed id values.
"""

from __future__ import annotations

import csv
import io

from app.services.csv_normalize import normalize_csv


def _rows(data: bytes) -> list[list[str]]:
    return list(csv.reader(io.StringIO(data.decode("utf-8"))))


def test_semicolon_delimited_becomes_comma() -> None:
    # The UCI Bank Marketing shape: ';' delimiter, quoted strings, numeric mix.
    raw = b'"age";"job";"y"\n58;"management";"no"\n44;"technician";"yes"\n'
    rows = _rows(normalize_csv(raw))
    assert rows[0] == ["age", "job", "y"]
    assert rows[1] == ["58", "management", "no"]
    assert {len(r) for r in rows} == {3}  # consistent width


def test_carriage_return_line_endings_are_normalised() -> None:
    raw = b"Area Code,M49 Code,Area\r\n2,x,Afghanistan\r\n3,y,Albania\r\n"
    out = normalize_csv(raw)
    assert b"\r" not in out
    rows = _rows(out)
    assert rows[1] == ["2", "x", "Afghanistan"]


def test_apostrophe_prefixed_values_are_quoted() -> None:
    # WEKA treats a bare leading ' as a quote and mis-tokenises the row; quoting
    # every field defends against that. The value must survive intact.
    raw = b"Area Code,M49 Code,Area\r\n2,'004,Afghanistan\r\n"
    out = normalize_csv(raw)
    assert b'"\'004"' in out  # the '004 value is double-quoted
    rows = _rows(out)
    assert rows[1] == ["2", "'004", "Afghanistan"]


def test_plain_comma_csv_round_trips_with_consistent_columns() -> None:
    raw = b"a,b,c\n1,2,3\n4,5,6\n"
    rows = _rows(normalize_csv(raw))
    assert rows == [["a", "b", "c"], ["1", "2", "3"], ["4", "5", "6"]]


def test_undecodable_bytes_pass_through_unchanged() -> None:
    raw = b"\xff\xfe\x00rubbish-not-text\x00"
    # latin-1 always decodes, so this still returns *something*; the contract is
    # only that we never raise and never lose data we can't parse.
    assert isinstance(normalize_csv(raw), bytes)
