"""GLAMLI research telemetry event schema (Python side).

Re-exports the canonical event-name list and the event envelope. The single
source of truth is ``events.json`` (master plan §11); see ``names.py``.
"""

from .__about__ import schema_version
from .envelope import EventEnvelope
from .names import EVENT_GROUPS, EVENT_NAMES, EventName, is_event_name

__all__ = [
    "EVENT_GROUPS",
    "EVENT_NAMES",
    "EventEnvelope",
    "EventName",
    "is_event_name",
    "schema_version",
]
