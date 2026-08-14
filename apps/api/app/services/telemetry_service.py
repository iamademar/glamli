"""Persist research telemetry batches idempotently (master §11).

The endpoint validates each event against the shared EventEnvelope (unknown event
names are already rejected at that layer). This service stamps server_timestamp
from the single clock and bulk-inserts with ON CONFLICT DO NOTHING on the
event_id unique constraint, so a replayed batch is a no-op and concurrent replays
are race-safe. event_id is the SOLE idempotency key — client_sequence is a
per-participant ordering hint (indexed, not unique), so a sequence that repeats
across reloads/tabs never causes a failed insert.

Privacy: this module must never log event payloads or participant responses
(master §11). Operational logs stay free of research content.
"""

from __future__ import annotations

from glamli_study_events import EventEnvelope
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import ids
from app.core.time import utc_now
from app.models.telemetry import UiEvent


def _row_from_envelope(env: EventEnvelope, server_ts) -> dict:
    return {
        "id": ids.new_event_row_id(),
        "event_id": env.event_id,
        "participant_code": env.participant_code,
        "study_session_id": env.study_session_id,
        "condition_run_id": env.condition_run_id,
        "task_attempt_id": env.task_attempt_id,
        "event_version": env.event_version,
        "condition": env.condition,
        "task_code": env.task_code,
        "stage": env.stage,
        "agent_role": env.agent_role,
        "name": env.name,
        "client_timestamp": env.client_timestamp,
        "server_timestamp": server_ts,
        "client_sequence": env.client_sequence,
        "entity_id": env.entity_id,
        "payload": env.payload,
    }


async def persist_batch(session: AsyncSession, events: list[EventEnvelope]) -> dict[str, int]:
    """Insert events idempotently; return {accepted, duplicates, total}."""
    server_ts = utc_now()
    rows = [_row_from_envelope(env, server_ts) for env in events]

    stmt = (
        pg_insert(UiEvent)
        .values(rows)
        .on_conflict_do_nothing(index_elements=[UiEvent.event_id])
        .returning(UiEvent.event_id)
    )
    result = await session.execute(stmt)
    inserted = len(result.fetchall())
    await session.commit()

    total = len(rows)
    return {"accepted": inserted, "duplicates": total - inserted, "total": total}
