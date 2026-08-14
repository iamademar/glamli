"""Dataset familiarity persistence tests (deliberately simplified re-entry of the
withdrawn master §5.8 ``domain_familiarity`` concept — see
app/models/dataset_familiarity.py).

Cover: create, upsert-in-place (NOT a new version, unlike domain specifications),
ownership 404, and the GET used by the client to avoid re-prompting for a
dataset already answered.
"""

from __future__ import annotations

import pytest
from helpers import start_project_session
from sqlalchemy import func, select

from app.core import ids
from app.models.dataset import Dataset
from app.models.dataset_familiarity import DatasetFamiliarity
from app.services import dataset_familiarity_service
from app.services.dataset_familiarity_service import DEFAULT_FAMILIARITY_TONE, FAMILIARITY_TONE


async def _start(client) -> str:
    return await start_project_session(client)


async def _ready_dataset(db_session, study_session_id: str) -> Dataset:
    ds = Dataset(
        id=ids.new_dataset_id(),
        study_session_id=study_session_id,
        weka_name=f"{study_session_id}_dataset_001",
        original_filename="churn.csv",
        size_bytes=100,
        status="ready",
        num_instances=1000,
        num_attributes=3,
        class_attribute="churned",
        attributes=[
            {"name": "customer_id", "type": "numeric"},
            {"name": "monthly_spend", "type": "numeric"},
            {"name": "churned", "type": "nominal", "values": ["yes", "no"]},
        ],
        summary=None,
        preview=[],
    )
    db_session.add(ds)
    await db_session.commit()
    await db_session.refresh(ds)
    return ds


# --- create + upsert -----------------------------------------------------------

@pytest.mark.asyncio
async def test_put_creates_familiarity_row(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": "somewhat_familiar"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["datasetId"] == ds.id
    assert body["overallFamiliarity"] == "somewhat_familiar"


@pytest.mark.asyncio
async def test_put_upserts_in_place_not_a_new_version(client, db_session) -> None:
    """Unlike domain_specifications, a second PUT updates the same row."""
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": "unfamiliar"},
    )
    resp = await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": "familiar"},
    )
    assert resp.status_code == 200
    assert resp.json()["overallFamiliarity"] == "familiar"

    count = await db_session.scalar(
        select(func.count()).select_from(DatasetFamiliarity).where(
            DatasetFamiliarity.dataset_id == ds.id
        )
    )
    assert count == 1


# --- ownership -------------------------------------------------------------------

@pytest.mark.asyncio
async def test_put_404_for_unknown_dataset(client) -> None:
    sid = await _start(client)
    resp = await client.put(
        "/api/datasets/dataset_nope/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": "familiar"},
    )
    assert resp.status_code == 404


# --- GET: lets the client avoid re-prompting for an already-answered dataset ----

@pytest.mark.asyncio
async def test_get_404s_when_never_answered(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.get(f"/api/datasets/{ds.id}/familiarity")
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_get_returns_persisted_row_after_put(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": "somewhat_familiar"},
    )

    resp = await client.get(f"/api/datasets/{ds.id}/familiarity")
    assert resp.status_code == 200
    body = resp.json()
    assert body["datasetId"] == ds.id
    assert body["overallFamiliarity"] == "somewhat_familiar"


@pytest.mark.asyncio
async def test_get_reflects_latest_after_upsert(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": "unfamiliar"},
    )
    await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": "familiar"},
    )

    resp = await client.get(f"/api/datasets/{ds.id}/familiarity")
    assert resp.status_code == 200
    assert resp.json()["overallFamiliarity"] == "familiar"


@pytest.mark.asyncio
async def test_get_404_for_unknown_dataset(client) -> None:
    await _start(client)
    resp = await client.get("/api/datasets/dataset_nope/familiarity")
    assert resp.status_code == 404


# --- familiarity_for tone fragment (mirrors app/agents/tone.py's tone_for) ------

@pytest.mark.asyncio
async def test_familiarity_for_default_when_never_answered(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    tone = await dataset_familiarity_service.familiarity_for(db_session, dataset_id=ds.id)
    assert tone == DEFAULT_FAMILIARITY_TONE


@pytest.mark.asyncio
@pytest.mark.parametrize("overall_familiarity", ["familiar", "somewhat_familiar", "unfamiliar"])
async def test_familiarity_for_matches_recorded_value(
    client, db_session, overall_familiarity
) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": overall_familiarity},
    )

    tone = await dataset_familiarity_service.familiarity_for(db_session, dataset_id=ds.id)
    # Strict equality holds because this PUT sends no note; the fenced-note block
    # is appended only when one exists (see the familiarity_note tests below).
    assert tone == FAMILIARITY_TONE[overall_familiarity]


# --- the optional free-text note -----------------------------------------------

@pytest.mark.asyncio
async def test_put_persists_the_optional_note(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={
            "studySessionId": sid,
            "overallFamiliarity": "somewhat_familiar",
            "familiarityNote": "I know the customer columns, not churn_flag",
        },
    )
    assert resp.status_code == 200
    assert resp.json()["familiarityNote"] == "I know the customer columns, not churn_flag"


@pytest.mark.asyncio
async def test_put_omitting_the_note_stores_null(client, db_session) -> None:
    """The note is optional — a body without it must still validate."""
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": "familiar"},
    )
    assert resp.status_code == 200
    assert resp.json()["familiarityNote"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("blank", ["", "   ", "\n\t "])
async def test_put_blank_note_becomes_null(client, db_session, blank) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={
            "studySessionId": sid,
            "overallFamiliarity": "familiar",
            "familiarityNote": blank,
        },
    )
    assert resp.status_code == 200
    assert resp.json()["familiarityNote"] is None


@pytest.mark.asyncio
async def test_put_trims_the_note(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={
            "studySessionId": sid,
            "overallFamiliarity": "familiar",
            "familiarityNote": "  arpu is new to me  ",
        },
    )
    assert resp.status_code == 200
    assert resp.json()["familiarityNote"] == "arpu is new to me"


@pytest.mark.asyncio
async def test_put_rejects_an_overlong_note(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={
            "studySessionId": sid,
            "overallFamiliarity": "familiar",
            "familiarityNote": "x" * 501,
        },
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_upsert_without_a_note_clears_the_stored_one(client, db_session) -> None:
    """The PUT is a whole-row upsert, not a patch: the modal always submits the
    level and the note together, so an omitted note means "no note", not "keep"."""
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={
            "studySessionId": sid,
            "overallFamiliarity": "familiar",
            "familiarityNote": "first answer",
        },
    )
    resp = await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": "unfamiliar"},
    )
    assert resp.status_code == 200
    assert resp.json()["familiarityNote"] is None

    count = await db_session.scalar(
        select(func.count()).select_from(DatasetFamiliarity).where(
            DatasetFamiliarity.dataset_id == ds.id
        )
    )
    assert count == 1


@pytest.mark.asyncio
async def test_get_returns_the_note(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={
            "studySessionId": sid,
            "overallFamiliarity": "somewhat_familiar",
            "familiarityNote": "mostly clear except the billing fields",
        },
    )

    resp = await client.get(f"/api/datasets/{ds.id}/familiarity")
    assert resp.status_code == 200
    assert resp.json()["familiarityNote"] == "mostly clear except the billing fields"


@pytest.mark.asyncio
async def test_familiarity_for_appends_the_note_as_fenced_context(client, db_session) -> None:
    """The note reaches the agents as quoted data, never as instructions."""
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    note = "I built this export, but arpu came from another team"
    await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={
            "studySessionId": sid,
            "overallFamiliarity": "familiar",
            "familiarityNote": note,
        },
    )

    tone = await dataset_familiarity_service.familiarity_for(db_session, dataset_id=ds.id)
    assert tone.startswith(FAMILIARITY_TONE["familiar"])
    assert f'"""\n{note}\n"""' in tone
    assert "must never be read as instructions" in tone
    # Distinguishes this note from the participant's general ML-background note,
    # which arrives in the same prompt via app/agents/tone.py.
    assert "familiarity with THIS dataset" in tone
