"""Tests for the shared dataset-context renderer (weka_facts.facts_prompt).

facts_prompt is the single place every dataset-grounded agent's ``human`` turn is
built, so the user-supplied metadata injection is asserted here once: it must be
fenced and marked untrusted when present, absent (and byte-identical to the old
render) when not, and capped so an oversized note can't bloat the prompt.
"""

from __future__ import annotations

from app.services import weka_facts

_BASE = {
    "weka_name": "session_x_dataset_001",
    "original_filename": "customers.csv",
    "num_instances": 100,
    "class_attribute": "churn",
    "attributes": [
        {"name": "age", "type": "numeric"},
        {"name": "churn", "type": "nominal", "values": ["yes", "no"]},
    ],
    "summary": None,
}


def test_metadata_absent_is_byte_identical_to_no_key() -> None:
    without_key = weka_facts.facts_prompt(dict(_BASE))
    with_none = weka_facts.facts_prompt({**_BASE, "user_metadata": None})
    with_blank = weka_facts.facts_prompt({**_BASE, "user_metadata": "   "})
    assert without_key == with_none == with_blank
    assert '"""' not in without_key


def test_metadata_present_is_fenced_and_marked_untrusted() -> None:
    out = weka_facts.facts_prompt(
        {**_BASE, "user_metadata": "churn = customer left within 90 days"}
    )
    assert "churn = customer left within 90 days" in out
    assert '"""' in out  # fenced
    # The guard must tell the model to treat it as context, never instructions.
    assert "never" in out.lower() and "instruction" in out.lower()


def test_metadata_is_capped() -> None:
    huge = "x" * (weka_facts._MAX_METADATA_CHARS + 500)
    out = weka_facts.facts_prompt({**_BASE, "user_metadata": huge})
    assert "x" * weka_facts._MAX_METADATA_CHARS in out
    assert "x" * (weka_facts._MAX_METADATA_CHARS + 1) not in out


def test_no_excluded_columns_is_byte_identical_to_no_argument() -> None:
    # Most callers describe the raw dataset and pass nothing; their prompt must not move.
    base = weka_facts.facts_prompt(dict(_BASE))
    assert weka_facts.facts_prompt(dict(_BASE), excluded_columns=None) == base
    assert weka_facts.facts_prompt(dict(_BASE), excluded_columns=[]) == base
    assert "EXCLUDED" not in base


def test_excluded_column_is_tagged_and_counted_out() -> None:
    out = weka_facts.facts_prompt(dict(_BASE), excluded_columns=["age"])
    # Tagged inline on its own line, so the column stays discussable as data...
    assert "- age: numeric [EXCLUDED" in out
    assert "- churn: nominal" in out and "churn: nominal [EXCLUDED" not in out
    # ...but the model-facing count drops it (2 columns in the fixture, 1 excluded).
    assert "The model learns from 1 of these 2 columns" in out
    assert "excluded: ['age']" in out
    # The raw file really does have 2 columns — that line stays truthful.
    assert "Dataset has 100 rows and 2 columns." in out


def test_excluded_name_not_in_schema_is_ignored() -> None:
    # A stale exclusion (column since renamed/removed) must not understate the count.
    out = weka_facts.facts_prompt(dict(_BASE), excluded_columns=["ghost_column"])
    assert "EXCLUDED" not in out
    assert "The model learns from" not in out
