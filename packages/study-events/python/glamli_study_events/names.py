"""Canonical GLAMLI research telemetry event names.

The names are loaded at import time from the single source of truth,
``events.json`` (master plan §11). Nothing here hard-codes the list — the
TypeScript module loads the same file, and a parity test asserts the two derive
the identical set.

Type-checking note: ``EventName`` is a ``Literal`` constructed from the JSON at
runtime, so static checkers (mypy) cannot narrow it and will treat it as ``str``.
Runtime validation by Pydantic is authoritative here — an unknown event name is
rejected at validation time, which is what the study needs. This is a deliberate
tradeoff to keep a single source of truth without a codegen build step.
"""

from __future__ import annotations

import json
from importlib import resources
from pathlib import Path
from typing import Literal


def _load_events_json() -> dict:
    # Preferred: events.json packaged alongside this module (force-included at
    # build time, see pyproject.toml). Works when the package is installed.
    try:
        resource = resources.files("glamli_study_events").joinpath("events.json")
        if resource.is_file():
            with resource.open("r", encoding="utf-8") as fh:
                return json.load(fh)
    except (FileNotFoundError, ModuleNotFoundError):
        pass

    # Fallback for running from source (tests, editable installs before build):
    # the single source of truth lives at packages/study-events/events.json,
    # i.e. two levels up from this file.
    source_path = Path(__file__).resolve().parents[2] / "events.json"
    with source_path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


_data = _load_events_json()

#: All event names as a flat, sorted, de-duplicated tuple.
EVENT_NAMES: tuple[str, ...] = tuple(
    sorted({name for names in _data["groups"].values() for name in names})
)

#: The event groups, preserved for documentation / grouping in UIs.
EVENT_GROUPS: dict[str, tuple[str, ...]] = {
    group: tuple(names) for group, names in _data["groups"].items()
}

#: Literal type of valid event names. Constructed at runtime from EVENT_NAMES.
EventName = Literal[EVENT_NAMES]  # type: ignore[valid-type]


def is_event_name(value: str) -> bool:
    """Return True if ``value`` is a known event name."""
    return value in EVENT_NAMES
