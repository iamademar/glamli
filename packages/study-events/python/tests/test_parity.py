"""Parity test: the Python event-name list must equal the source-of-truth JSON,
and (when Node is available) the TypeScript list derived from the same JSON.

This is the Plan 01 acceptance test — it proves the frontend and backend share
one identical event-name set with no drift.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import glamli_study_events as e
import pytest

# packages/study-events/ is three levels up from python/tests/test_parity.py
ROOT = Path(__file__).resolve().parents[2]
EVENTS_JSON = ROOT / "events.json"
TS_INDEX = ROOT / "ts" / "index.ts"


def _json_names() -> list[str]:
    data = json.loads(EVENTS_JSON.read_text(encoding="utf-8"))
    flat = [name for names in data["groups"].values() for name in names]
    return sorted(set(flat))


def test_no_duplicates_in_source() -> None:
    data = json.loads(EVENTS_JSON.read_text(encoding="utf-8"))
    flat = [name for names in data["groups"].values() for name in names]
    assert len(flat) == len(set(flat)), "duplicate event name(s) in events.json"


def test_python_matches_source_json() -> None:
    assert list(e.EVENT_NAMES) == _json_names()


def test_expected_count() -> None:
    # Master plan §11 defines 66 event names across 11 groups; the eda_checklist
    # group adds 4 more, the explore group 2 more, the Setup preprocessing editor
    # 1 more (experiment.preprocessing_edited), the Setup model editor 1 more
    # (experiment.models_edited), the Setup evaluation editor 1 more
    # (experiment.evaluation_edited), and the Upload-stage dataset familiarity
    # panel 1 more (dataset.familiarity_recorded — 78 across 13). The Domain
    # single-page redesign then dropped the wizard's domain.step_completed/
    # _skipped (no wizard steps to complete/skip anymore) and added
    # domain.reset_to_defaults for the topline's Reset-to-defaults action
    # (net -1 — 77 across 13). The Upload-stage optional metadata-file attach
    # then added dataset.metadata_attached (78 across 13), and the folder-browse
    # picker added dataset.folder_browsed (79 across 13). The Domain column
    # exclude control then added column.excluded for marking a column out of the
    # model (80 across 13). Point-and-ask added assistant.point_and_ask for the
    # click-to-ask affordance (81 across 13). The Setup metric editor then added
    # experiment.metrics_edited (82 across 13). A change here is intentional only —
    # bump this number deliberately when adding events.
    assert len(e.EVENT_NAMES) == 82
    assert len(e.EVENT_GROUPS) == 13


def test_ts_matches_python() -> None:
    """Derive the TS list the same way the TS module does and compare.

    The TS module computes EVENT_NAMES as `sort(unique(flat(groups)))` from the
    same events.json. We reproduce that derivation in Node from the raw JSON (no
    build step needed) so this stays a genuine cross-language check rather than a
    re-read of the Python result.
    """
    node = shutil.which("node")
    if node is None:
        pytest.skip("node not available; TS parity checked in the web/contracts CI job")

    script = (
        "const fs=require('fs');"
        f"const d=JSON.parse(fs.readFileSync({json.dumps(str(EVENTS_JSON))},'utf-8'));"
        "const names=[...new Set(Object.values(d.groups).flat())].sort();"
        "process.stdout.write(JSON.stringify(names));"
    )
    out = subprocess.run(
        [node, "-e", script], capture_output=True, text=True, check=True
    )
    ts_names = json.loads(out.stdout)
    assert ts_names == list(e.EVENT_NAMES)
