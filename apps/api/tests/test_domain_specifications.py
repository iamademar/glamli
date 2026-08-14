"""Domain specification persistence + workflow-gate tests (master §8 Stage 2, §12).

Cover: versioning (each PUT a new version), strict column validation (422 for any
column not in the real schema), and the domain→setup workflow gate reading the latest
spec. No LLM or WEKA — this is the deterministic persistence path.
"""

from __future__ import annotations

import pytest
from helpers import start_project_session
from sqlalchemy import func, select

from app.core import ids
from app.models.dataset import Dataset
from app.models.domain import DomainSpecification
from app.services import domain_spec_service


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


# --- versioning ---------------------------------------------------------------

@pytest.mark.asyncio
async def test_put_persists_incrementing_versions(client, db_session, monkeypatch) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    r1 = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={"studySessionId": sid, "taskType": "classification", "targetColumn": "churned"},
    )
    assert r1.status_code == 200
    assert r1.json()["version"] == 1

    r2 = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={
            "studySessionId": sid,
            "taskType": "classification",
            "targetColumn": "churned",
            "excludedColumns": ["customer_id"],
        },
    )
    assert r2.status_code == 200
    assert r2.json()["version"] == 2
    assert r2.json()["excludedColumns"] == ["customer_id"]

    # Two immutable rows; get_latest returns v2.
    count = await db_session.scalar(
        select(func.count()).select_from(DomainSpecification).where(
            DomainSpecification.dataset_id == ds.id
        )
    )
    assert count == 2
    latest = await domain_spec_service.get_latest(db_session, ds.id)
    assert latest.version == 2


# --- reading the spec back ----------------------------------------------------

@pytest.mark.asyncio
async def test_get_returns_latest_version(client, db_session) -> None:
    """The read side of the PUT: a client that lost its local working state restores
    the user's confirmed choices from here instead of re-asking the Domain stage."""
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={"studySessionId": sid, "taskType": "classification", "targetColumn": "churned"},
    )
    await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={
            "studySessionId": sid,
            "taskType": "classification",
            "targetColumn": "churned",
            "excludedColumns": ["customer_id"],
            "assumptions": ["Spend is in NZD."],
            "columns": [
                {"name": "monthly_spend", "role": "feature", "typeOverride": "nominal", "bins": 5}
            ],
        },
    )

    r = await client.get(f"/api/datasets/{ds.id}/domain-specification")
    assert r.status_code == 200
    body = r.json()
    assert body["version"] == 2
    assert body["taskType"] == "classification"
    assert body["targetColumn"] == "churned"
    assert body["excludedColumns"] == ["customer_id"]
    assert body["assumptions"] == ["Spend is in NZD."]
    # The per-column type override + its refinements survive the round trip.
    override = next(c for c in body["columns"] if c["name"] == "monthly_spend")
    assert override["typeOverride"] == "nominal"
    assert override["bins"] == 5


@pytest.mark.asyncio
async def test_get_404s_when_never_confirmed(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    r = await client.get(f"/api/datasets/{ds.id}/domain-specification")
    assert r.status_code == 404


# --- strict column validation -------------------------------------------------

@pytest.mark.asyncio
async def test_put_rejects_nonexistent_target(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={"studySessionId": sid, "taskType": "classification", "targetColumn": "ghost"},
    )
    assert resp.status_code == 422
    # Nothing persisted on rejection.
    count = await db_session.scalar(
        select(func.count()).select_from(DomainSpecification).where(
            DomainSpecification.dataset_id == ds.id
        )
    )
    assert count == 0


@pytest.mark.asyncio
async def test_put_rejects_nonexistent_excluded_or_leakage(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={
            "studySessionId": sid,
            "taskType": "classification",
            "targetColumn": "churned",
            "excludedColumns": ["customer_id", "ghost_id"],
        },
    )
    assert resp.status_code == 422


# --- leakage reasons ------------------------------------------------------------

@pytest.mark.asyncio
async def test_put_persists_and_round_trips_leakage_reasons(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={
            "studySessionId": sid,
            "taskType": "classification",
            "targetColumn": "churned",
            "possibleLeakageColumns": ["monthly_spend"],
            "possibleLeakageReasons": [
                {
                    "column": "monthly_spend",
                    "grounded": "A numeric column.",
                    "groundedSource": "values",
                    "theorized": "Correlated with the target.",
                },
            ],
        },
    )
    assert resp.status_code == 200
    assert resp.json()["possibleLeakageReasons"] == [
        {
            "column": "monthly_spend",
            "grounded": "A numeric column.",
            "groundedSource": "values",
            "theorized": "Correlated with the target.",
        },
    ]


@pytest.mark.asyncio
async def test_put_rejects_leakage_reason_for_unknown_column(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={
            "studySessionId": sid,
            "taskType": "classification",
            "targetColumn": "churned",
            "possibleLeakageReasons": [
                {"column": "ghost_column", "theorized": "Does not exist."},
            ],
        },
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_put_persists_and_round_trips_excluded_reasons(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={
            "studySessionId": sid,
            "taskType": "classification",
            "targetColumn": "churned",
            "excludedColumns": ["customer_id"],
            "excludedReasons": [
                {"column": "customer_id", "reason": "A unique row identifier."},
            ],
        },
    )
    assert resp.status_code == 200
    assert resp.json()["excludedReasons"] == [
        {"column": "customer_id", "reason": "A unique row identifier."},
    ]


@pytest.mark.asyncio
async def test_put_rejects_excluded_reason_for_unknown_column(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={
            "studySessionId": sid,
            "taskType": "classification",
            "targetColumn": "churned",
            "excludedReasons": [
                {"column": "ghost_column", "reason": "Does not exist."},
            ],
        },
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_put_defaults_excluded_reasons_to_empty_when_omitted(client, db_session) -> None:
    # A spec with excludedColumns but no excludedReasons reads back an empty list.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={
            "studySessionId": sid,
            "taskType": "classification",
            "targetColumn": "churned",
            "excludedColumns": ["customer_id"],
        },
    )
    assert resp.status_code == 200
    assert resp.json()["excludedColumns"] == ["customer_id"]
    assert resp.json()["excludedReasons"] == []


# --- type-override validation -------------------------------------------------

@pytest.mark.asyncio
async def test_put_persists_legal_type_override(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={
            "studySessionId": sid,
            "taskType": "classification",
            "targetColumn": "churned",
            "columns": [
                {"name": "monthly_spend", "typeOverride": "nominal"},  # numeric→nominal, legal
            ],
        },
    )
    assert resp.status_code == 200
    cols = {c["name"]: c for c in resp.json()["columns"]}
    assert cols["monthly_spend"]["typeOverride"] == "nominal"


@pytest.mark.asyncio
async def test_put_rejects_illegal_type_override(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={
            "studySessionId": sid,
            "taskType": "classification",
            "targetColumn": "churned",
            "columns": [{"name": "monthly_spend", "typeOverride": "date"}],  # numeric→date, illegal
        },
    )
    assert resp.status_code == 422
    # Nothing persisted on rejection.
    count = await db_session.scalar(
        select(func.count()).select_from(DomainSpecification).where(
            DomainSpecification.dataset_id == ds.id
        )
    )
    assert count == 0


@pytest.mark.asyncio
async def test_put_rejects_target_column_type_override(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={
            "studySessionId": sid,
            "taskType": "classification",
            "targetColumn": "churned",
            "columns": [{"name": "churned", "typeOverride": "string"}],  # target — forbidden
        },
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_put_404_for_unknown_dataset(client) -> None:
    sid = await _start(client)
    resp = await client.put(
        "/api/datasets/dataset_nope/domain-specification",
        json={"studySessionId": sid, "taskType": "classification", "targetColumn": "x"},
    )
    assert resp.status_code == 404


# --- task-type / target-type compatibility ------------------------------------

@pytest.mark.asyncio
async def test_put_rejects_regression_on_nominal_target(client, db_session) -> None:
    # ``churned`` is nominal; a regression task predicts a number → 422 with a hint.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={"studySessionId": sid, "taskType": "regression", "targetColumn": "churned"},
    )
    assert resp.status_code == 422
    assert "numeric" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_put_rejects_classification_on_numeric_target(client, db_session) -> None:
    # ``monthly_spend`` is numeric; a classification task predicts a category → 422.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={"studySessionId": sid, "taskType": "classification", "targetColumn": "monthly_spend"},
    )
    assert resp.status_code == 422
    assert "categor" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_put_accepts_regression_on_numeric_target(client, db_session) -> None:
    # A matching task/target pair still saves (200) — the check only blocks mismatches.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={"studySessionId": sid, "taskType": "regression", "targetColumn": "monthly_spend"},
    )
    assert resp.status_code == 200


# --- workflow gate reads the latest spec --------------------------------------

@pytest.mark.asyncio
async def test_workflow_gate_reads_latest_spec(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    # Move to the domain stage so the GET reports the domain→setup transition.
    await client.patch(f"/api/study-sessions/{sid}/stage", json={"stage": "domain"})

    # No spec yet → setup is blocked.
    before = (await client.get(f"/api/study-sessions/{sid}/workflow")).json()
    assert "setup" not in before["allowedTransitions"]
    assert "setup" in before["blocked"]

    # Confirm a task type + target → setup becomes allowed.
    await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={"studySessionId": sid, "taskType": "classification", "targetColumn": "churned"},
    )
    after = (await client.get(f"/api/study-sessions/{sid}/workflow")).json()
    assert "setup" in after["allowedTransitions"]
