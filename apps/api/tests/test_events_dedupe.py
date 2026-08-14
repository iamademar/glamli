"""Telemetry batch idempotency tests (Plan 03; master §18 "duplicated event batch")."""

from __future__ import annotations

from datetime import datetime, timezone

import pytest
from helpers import sign_up, start_project_session
from sqlalchemy import func, select

from app.models.telemetry import UiEvent


def _event(session_id: str, event_id: str, seq: int, name: str = "stage.entered") -> dict:
    return {
        "eventId": event_id,
        "participantCode": "P200",
        "studySessionId": session_id,
        "condition": "GLAMLI",
        "stage": "upload",
        "name": name,
        "clientTimestamp": datetime.now(timezone.utc).isoformat(),
        "clientSequence": seq,
        "payload": {"k": "v"},
    }


@pytest.mark.asyncio
async def test_first_batch_accepted(client) -> None:
    sid = await start_project_session(client)
    batch = {"events": [_event(sid, "evt_1", 1), _event(sid, "evt_2", 2)]}
    resp = await client.post("/api/events/batch", json=batch)
    assert resp.status_code == 200
    body = resp.json()
    assert body == {"accepted": 2, "duplicates": 0, "total": 2}


@pytest.mark.asyncio
async def test_replayed_batch_inserts_zero(client, db_session) -> None:
    sid = await start_project_session(client)
    batch = {"events": [_event(sid, "evt_1", 1), _event(sid, "evt_2", 2)]}
    await client.post("/api/events/batch", json=batch)
    resp = await client.post("/api/events/batch", json=batch)  # replay
    assert resp.json() == {"accepted": 0, "duplicates": 2, "total": 2}

    count = await db_session.scalar(select(func.count()).select_from(UiEvent))
    assert count == 2  # not 4


@pytest.mark.asyncio
async def test_unknown_event_name_rejected(client) -> None:
    sid = await start_project_session(client)
    batch = {"events": [_event(sid, "evt_3", 3, name="not.a.real.event")]}
    resp = await client.post("/api/events/batch", json=batch)
    assert resp.status_code == 422  # validation error from EventEnvelope


@pytest.mark.asyncio
async def test_server_timestamp_is_stamped(client, db_session) -> None:
    sid = await start_project_session(client)
    await client.post("/api/events/batch", json={"events": [_event(sid, "evt_4", 4)]})
    row = await db_session.scalar(select(UiEvent).where(UiEvent.event_id == "evt_4"))
    assert row is not None
    assert row.server_timestamp is not None


@pytest.mark.asyncio
async def test_batch_requires_auth(client) -> None:
    resp = await client.post(
        "/api/events/batch", json={"events": [_event("session_x", "evt_5", 5)]}
    )
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_batch_rejects_foreign_session(client) -> None:
    """A batch naming a session the caller doesn't own is rejected whole."""
    sid_a = await start_project_session(client)
    client.cookies.clear()
    await sign_up(client, email="second@example.com")  # a different user

    resp = await client.post(
        "/api/events/batch", json={"events": [_event(sid_a, "evt_6", 6)]}
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_same_client_sequence_distinct_events_both_insert(client, db_session) -> None:
    """A clientSequence can legitimately repeat across reloads/tabs; two distinct
    events sharing (participant, sequence) must both insert, not 500."""
    sid = await start_project_session(client)
    # First event with sequence 1.
    r1 = await client.post("/api/events/batch", json={"events": [_event(sid, "evt_a", 1)]})
    assert r1.status_code == 200
    # A different event (different eventId) that reuses sequence 1.
    r2 = await client.post("/api/events/batch", json={"events": [_event(sid, "evt_b", 1)]})
    assert r2.status_code == 200
    assert r2.json()["accepted"] == 1
    count = await db_session.scalar(
        select(func.count()).select_from(UiEvent).where(UiEvent.client_sequence == 1)
    )
    assert count == 2
