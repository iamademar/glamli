"""Task Framing proposal cache tests (see app/models/task_framing_proposal.py).

Cover: 404 before the agent has ever run for a dataset, the GET reflecting the
proposal after propose_specification/POST /problem-specifications runs, upsert-
in-place (NOT a new version, mirrors dataset_familiarity) across repeated runs,
and ownership 404.
"""

from __future__ import annotations

import pytest
from glamli_contracts import LeakageReason, ProblemSpecification
from helpers import start_project_session
from sqlalchemy import func, select

from app.core import ids
from app.models.dataset import Dataset
from app.models.task_framing_proposal import TaskFramingProposal
from app.services import task_framing_service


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
        num_attributes=4,
        class_attribute="churned",
        attributes=[
            {"name": "customer_id", "type": "numeric"},
            {"name": "monthly_spend", "type": "numeric"},
            {"name": "cancellation_date", "type": "nominal", "values": ["x", "y"]},
            {"name": "churned", "type": "nominal", "values": ["yes", "no"]},
        ],
        summary=[{"name": "monthly_spend", "type": "numeric", "numeric": {"min": 0.0}}],
        preview=[[1, 50.0, "x", "yes"], [2, 12.0, "y", "no"]],
    )
    db_session.add(ds)
    await db_session.commit()
    await db_session.refresh(ds)
    return ds


def _spec(**overrides) -> ProblemSpecification:
    base = dict(
        business_goal="Predict whether a customer will leave.",
        task_type="classification",
        target_column="churned",
        prediction_unit="customer",
        positive_class="yes",
        success_priority="catch_more_positive_cases",
        possible_leakage_columns=["cancellation_date"],
        possible_leakage_reasons=[
            LeakageReason(
                column="cancellation_date",
                grounded="A date column that is empty for active customers.",
                grounded_source="values",
                theorized="Only set after a customer has already churned.",
            )
        ],
        assumptions=["A row is one customer."],
        clarification_required=False,
        clarification_question=None,
    )
    base.update(overrides)
    return ProblemSpecification(**base)


class _FakeStructured:
    def __init__(self, spec):
        self._spec = spec
        self.messages = None

    async def ainvoke(self, messages):
        self.messages = messages
        return self._spec


def _patch(monkeypatch, spec=None) -> _FakeStructured:
    fake = _FakeStructured(spec if spec is not None else _spec())
    monkeypatch.setattr(task_framing_service, "structured_model", lambda schema: fake)
    return fake


# --- GET: 404 before the agent has ever run -------------------------------------

@pytest.mark.asyncio
async def test_get_404s_when_never_proposed(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.get(f"/api/datasets/{ds.id}/task-framing-proposal")
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_get_404_for_unknown_dataset(client) -> None:
    await _start(client)
    resp = await client.get("/api/datasets/dataset_nope/task-framing-proposal")
    assert resp.status_code == 404


# --- GET reflects the proposal after the agent runs -----------------------------

@pytest.mark.asyncio
async def test_get_returns_cached_proposal_after_service_run(
    client, db_session, monkeypatch
) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await task_framing_service.propose_specification(
        db_session, dataset=ds, study_session_id=sid
    )

    resp = await client.get(f"/api/datasets/{ds.id}/task-framing-proposal")
    assert resp.status_code == 200
    body = resp.json()
    assert body["taskType"] == "classification"
    assert body["targetColumn"] == "churned"
    assert body["predictionUnit"] == "customer"
    assert body["successPriority"] == "catch_more_positive_cases"
    assert body["possibleLeakageColumns"] == ["cancellation_date"]
    assert body["possibleLeakageReasons"] == [
        {
            "column": "cancellation_date",
            "grounded": "A date column that is empty for active customers.",
            "groundedSource": "values",
            "theorized": "Only set after a customer has already churned.",
        }
    ]


@pytest.mark.asyncio
async def test_get_returns_cached_proposal_after_endpoint_run(
    client, db_session, monkeypatch
) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.post(
        "/api/problem-specifications",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 200

    resp = await client.get(f"/api/datasets/{ds.id}/task-framing-proposal")
    assert resp.status_code == 200
    assert resp.json()["targetColumn"] == "churned"


# --- upsert-in-place, NOT versioned ---------------------------------------------

@pytest.mark.asyncio
async def test_second_run_upserts_in_place_not_a_new_version(
    client, db_session, monkeypatch
) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    _patch(monkeypatch, spec=_spec(target_column="churned"))
    await task_framing_service.propose_specification(
        db_session, dataset=ds, study_session_id=sid
    )
    _patch(monkeypatch, spec=_spec(target_column="monthly_spend", task_type="regression"))
    await task_framing_service.propose_specification(
        db_session, dataset=ds, study_session_id=sid
    )

    resp = await client.get(f"/api/datasets/{ds.id}/task-framing-proposal")
    assert resp.status_code == 200
    body = resp.json()
    assert body["targetColumn"] == "monthly_spend"
    assert body["taskType"] == "regression"

    count = await db_session.scalar(
        select(func.count()).select_from(TaskFramingProposal).where(
            TaskFramingProposal.dataset_id == ds.id
        )
    )
    assert count == 1


# --- back-compat: legacy flat {column, reason} rows ------------------------------

@pytest.mark.asyncio
async def test_get_normalizes_legacy_flat_leakage_reason(client, db_session) -> None:
    # A row persisted before the grounded/theorized split stores the flat
    # {column, reason} shape with no `theorized`. The GET must still validate, mapping
    # the legacy single string into `theorized` (grounded/source null).
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    row = TaskFramingProposal(
        id=ids.new_task_framing_proposal_id(),
        dataset_id=ds.id,
        study_session_id=sid,
        business_goal="Predict whether a customer will leave.",
        task_type="classification",
        target_column="churned",
        prediction_unit="customer",
        positive_class="yes",
        success_priority="catch_more_positive_cases",
        possible_leakage_columns=["cancellation_date"],
        possible_leakage_reasons=[
            {"column": "cancellation_date", "reason": "Only set after churn."}
        ],
        assumptions=[],
        clarification_required=False,
        clarification_question=None,
    )
    db_session.add(row)
    await db_session.commit()

    resp = await client.get(f"/api/datasets/{ds.id}/task-framing-proposal")
    assert resp.status_code == 200
    assert resp.json()["possibleLeakageReasons"] == [
        {
            "column": "cancellation_date",
            "grounded": None,
            "groundedSource": None,
            "theorized": "Only set after churn.",
        }
    ]
