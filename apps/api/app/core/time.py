"""Single clock source for the backend.

All server-side timestamps (notably ``server_timestamp`` on telemetry events) go
through ``utc_now()`` so tests can monkeypatch one function and the whole app
shares one notion of "now".
"""

from __future__ import annotations

from datetime import datetime, timezone


def utc_now() -> datetime:
    return datetime.now(timezone.utc)
