"""Column groups service + endpoint tests (slice 10 follow-up, master §8 Stage 5).

The LLM (``structured_model``) is mocked; no WEKA tool is called (groups are built from
the stored profile). Cover: the coverage guarantee (every input column lands in exactly
one group; hallucinated names dropped; duplicates deduped; omitted columns swept into a
trailing "Other" group), target/excluded omission, telemetry rows, failure handling, and
the endpoint wiring (200 / 404 / 422).
"""

from __future__ import annotations

import pytest
from glamli_contracts import ColumnGroup, ColumnGroups
from helpers import start_project_session
from sqlalchemy import select

from app.core import ids
from app.models.agent_telemetry import AgentRun, LlmCall
from app.models.dataset import Dataset
from app.services import column_groups_service
from app.services.column_groups_service import OTHER_GROUP_NAME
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
        num_attributes=4,
        class_attribute="churned",
        attributes=[
            {"name": "customer_id", "type": "numeric"},
            {"name": "age", "type": "numeric"},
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


class _FakeStructured:
    def __init__(self, result):
        self._result = result
        self.messages = None

    async def ainvoke(self, messages):
        self.messages = messages
        return self._result


def _patch(monkeypatch, result: ColumnGroups) -> _FakeStructured:
    fake = _FakeStructured(result)
    monkeypatch.setattr(
        column_groups_service,
        "structured_model",
        lambda schema: fake,
    )
    return fake


# --- coverage guarantee -------------------------------------------------------

@pytest.mark.asyncio
async def test_groups_cover_every_input_column_once(client, db_session, monkeypatch) -> None:
    # The agent groups two of three input columns, dupes one, and names a ghost column.
    result = ColumnGroups(
        groups=[
            ColumnGroup(name="Person", columns=["age", "customer_id", "ghost"]),
            ColumnGroup(name="Money", columns=["age"]),  # dup age → first group wins
        ]
    )
    _patch(monkeypatch, result)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    out = await column_groups_service.generate_groups(
        db_session, dataset=ds, study_session_id=sid, target_column="churned"
    )

    # Target excluded; every real input column appears exactly once across the groups.
    flat = [c for _name, cols in out.groups for c in cols]
    assert sorted(flat) == ["age", "customer_id", "monthly_spend"]
    assert "churned" not in flat and "ghost" not in flat
    # monthly_spend was omitted by the agent → swept into a trailing "Other" group.
    assert out.groups[-1][0] == OTHER_GROUP_NAME
    assert out.groups[-1][1] == ["monthly_spend"]
    # age landed in the first group that claimed it, not the duplicate.
    person = dict(out.groups)["Person"]
    assert "age" in person and "customer_id" in person


@pytest.mark.asyncio
async def test_excluded_columns_are_omitted(client, db_session, monkeypatch) -> None:
    result = ColumnGroups(
        groups=[ColumnGroup(name="Person", columns=["age", "customer_id"])]
    )
    _patch(monkeypatch, result)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    out = await column_groups_service.generate_groups(
        db_session,
        dataset=ds,
        study_session_id=sid,
        target_column="churned",
        excluded_columns=["customer_id"],  # e.g. an identifier / join key
    )
    flat = [c for _name, cols in out.groups for c in cols]
    assert "customer_id" not in flat  # excluded never placed
    assert sorted(flat) == ["age", "monthly_spend"]


# --- telemetry + failure handling --------------------------------------------

@pytest.mark.asyncio
async def test_writes_telemetry(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch, ColumnGroups(groups=[ColumnGroup(name="All", columns=["age"])]))
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await column_groups_service.generate_groups(
        db_session, dataset=ds, study_session_id=sid, target_column="churned"
    )

    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run is not None and run.status == "completed" and run.output_valid is True
    assert run.agent_role == "task_framing"
    llm = await db_session.scalar(select(LlmCall).where(LlmCall.agent_run_id == run.id))
    assert llm is not None and llm.status == "completed"


# --- dataset familiarity tone --------------------------------------------------

@pytest.mark.asyncio
async def test_uses_default_familiarity_tone_when_unrecorded(
    client, db_session, monkeypatch
) -> None:
    fake = _patch(monkeypatch, ColumnGroups(groups=[ColumnGroup(name="All", columns=["age"])]))
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await column_groups_service.generate_groups(
        db_session, dataset=ds, study_session_id=sid, target_column="churned"
    )

    tone_message = fake.messages[1][1]
    assert DEFAULT_FAMILIARITY_TONE in tone_message


@pytest.mark.asyncio
@pytest.mark.parametrize("overall_familiarity", ["familiar", "somewhat_familiar", "unfamiliar"])
async def test_uses_the_dataset_familiarity_tone(
    client, db_session, monkeypatch, overall_familiarity
) -> None:
    fake = _patch(monkeypatch, ColumnGroups(groups=[ColumnGroup(name="All", columns=["age"])]))
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": overall_familiarity},
    )

    await column_groups_service.generate_groups(
        db_session, dataset=ds, study_session_id=sid, target_column="churned"
    )

    assert FAMILIARITY_TONE[overall_familiarity] in fake.messages[1][1]


# --- failure handling ---------------------------------------------------------

@pytest.mark.asyncio
async def test_invalid_structured_output_marks_run_failed(client, db_session, monkeypatch) -> None:
    class _Boom:
        async def ainvoke(self, _messages):
            raise ValueError("schema mismatch")

    monkeypatch.setattr(column_groups_service, "structured_model", lambda schema: _Boom())
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(column_groups_service.ColumnGroupsError):
        await column_groups_service.generate_groups(
            db_session, dataset=ds, study_session_id=sid, target_column="churned"
        )
    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run.status == "failed" and run.output_valid is False


# --- endpoint wiring ----------------------------------------------------------

@pytest.mark.asyncio
async def test_endpoint_returns_groups(client, db_session, monkeypatch) -> None:
    _patch(
        monkeypatch,
        ColumnGroups(
            groups=[
                ColumnGroup(name="Person", columns=["age", "customer_id"]),
                ColumnGroup(name="Money", columns=["monthly_spend"]),
            ]
        ),
    )
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.post(
        "/api/column-groups",
        json={"datasetId": ds.id, "studySessionId": sid, "targetColumn": "churned"},
    )
    assert resp.status_code == 200
    body = resp.json()
    names = [g["name"] for g in body["groups"]]
    assert names == ["Person", "Money"]
    flat = [c for g in body["groups"] for c in g["columns"]]
    assert sorted(flat) == ["age", "customer_id", "monthly_spend"]
    assert "churned" not in flat


@pytest.mark.asyncio
async def test_endpoint_404_for_unknown_dataset(client) -> None:
    sid = await _start(client)
    resp = await client.post(
        "/api/column-groups",
        json={"datasetId": "dataset_nope", "studySessionId": sid},
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_endpoint_422_when_dataset_not_ready(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch, ColumnGroups(groups=[ColumnGroup(name="All", columns=["age"])]))
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    ds.status = "uploading"
    db_session.add(ds)
    await db_session.commit()

    resp = await client.post(
        "/api/column-groups",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 422
