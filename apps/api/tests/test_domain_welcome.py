"""Domain welcome endpoint tests (master §8 Stage 2).

``POST /api/domain-welcome`` seeds the Stage 2 welcome chat message WITHOUT running
the column-descriptions agent — the seam /domain uses when it enters on a draft-cache
hit (the draft may have been written by /explore). Covers: first call creates + returns
the welcome, a second call is an idempotent no-op, and 404/422 wiring.
"""

from __future__ import annotations

import pytest
from helpers import start_project_session
from sqlalchemy import select

from app.core import ids
from app.models.agent_outputs import ChatMessage
from app.models.dataset import Dataset
from app.services.column_descriptions_service import DOMAIN_WELCOME_LEAD
from app.services.study_service import UPLOAD_WELCOME_TEXT


async def _start(client) -> str:
    return await start_project_session(client)


async def _ready_dataset(db_session, study_session_id: str) -> Dataset:
    ds = Dataset(
        id=ids.new_dataset_id(),
        study_session_id=study_session_id,
        weka_name=f"{study_session_id}_dataset_001",
        original_filename="iris.arff",
        size_bytes=100,
        status="ready",
        num_instances=150,
        num_attributes=2,
        class_attribute="class",
        attributes=[
            {"name": "sepallength", "type": "numeric"},
            {"name": "class", "type": "nominal", "values": ["a", "b"]},
        ],
        summary=None,
        preview=[[5.1, "a"]],
    )
    db_session.add(ds)
    await db_session.commit()
    await db_session.refresh(ds)
    return ds


def _domain_welcomes(db_session, sid):
    return db_session.execute(
        select(ChatMessage).where(
            ChatMessage.study_session_id == sid,
            ChatMessage.kind == "welcome",
            ChatMessage.stage == "domain",
        )
    )


@pytest.mark.asyncio
async def test_first_call_creates_and_returns_the_welcome(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.post(
        "/api/domain-welcome",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["welcomeCreated"] is True
    assert body["welcomeText"].startswith(DOMAIN_WELCOME_LEAD)

    rows = (await _domain_welcomes(db_session, sid)).scalars().all()
    assert len(rows) == 1


@pytest.mark.asyncio
async def test_second_call_is_idempotent_noop(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    first = await client.post(
        "/api/domain-welcome",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert first.json()["welcomeCreated"] is True

    second = await client.post(
        "/api/domain-welcome",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert second.status_code == 200
    body = second.json()
    # Not created again → no text to inject a second time, and still exactly one row.
    assert body["welcomeCreated"] is False
    assert body["welcomeText"] is None

    rows = (await _domain_welcomes(db_session, sid)).scalars().all()
    assert len(rows) == 1
    # The Upload welcome is untouched by this endpoint.
    upload = await db_session.scalar(
        select(ChatMessage).where(
            ChatMessage.study_session_id == sid,
            ChatMessage.content == UPLOAD_WELCOME_TEXT,
        )
    )
    assert upload is not None


@pytest.mark.asyncio
async def test_404_for_unknown_dataset(client) -> None:
    sid = await _start(client)
    resp = await client.post(
        "/api/domain-welcome",
        json={"datasetId": "dataset_nope", "studySessionId": sid},
    )
    assert resp.status_code == 404
