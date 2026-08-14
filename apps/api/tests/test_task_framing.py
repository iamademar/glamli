"""Task Framing service + endpoint tests (master §5.2, plan 07).

The LLM (``structured_model``) is mocked; no WEKA tool is called (Task Framing builds
its facts from the stored profile, and ``weka_histogram`` is outside its allowlist).
Cover: read-only allowlist, structured-output validity, hallucinated-column dropping,
leakage/identifier warning generation, the clarification path, failure handling, and the
endpoint wiring (200 / 404 / 422).
"""

from __future__ import annotations

import pytest
from glamli_contracts import LeakageReason, ProblemSpecification
from helpers import start_project_session
from sqlalchemy import select

from app.agents.roles import AgentRole, is_allowed
from app.core import ids
from app.models.agent_outputs import ChatMessage
from app.models.agent_telemetry import AgentRun, LlmCall
from app.models.dataset import Dataset
from app.services import task_framing_service
from app.services.dataset_familiarity_service import DEFAULT_FAMILIARITY_TONE, FAMILIARITY_TONE
from app.services.study_service import UPLOAD_WELCOME_TEXT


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
                grounded="A date column empty for active customers.",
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


# --- read-only allowlist ------------------------------------------------------

def test_task_framing_allowlist_is_read_only():
    # No training/prediction/upload tool is reachable by the task-framing agent.
    for tool in ("weka_train", "weka_predict", "weka_transform", "weka_upload_dataset"):
        assert not is_allowed(AgentRole.TASK_FRAMING, tool)
    # The three EDA reads it is granted.
    for tool in ("weka_get_dataset", "weka_dataset_summary", "weka_attribute_stats"):
        assert is_allowed(AgentRole.TASK_FRAMING, tool)
    # weka_histogram is NOT granted (the service must not rely on it).
    assert not is_allowed(AgentRole.TASK_FRAMING, "weka_histogram")


# --- structured-output validity -----------------------------------------------

@pytest.mark.asyncio
async def test_proposes_valid_spec(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    spec = await task_framing_service.propose_specification(
        db_session, dataset=ds, study_session_id=sid
    )
    assert spec.task_type == "classification"
    assert spec.target_column == "churned"


@pytest.mark.asyncio
async def test_hallucinated_target_is_dropped(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch, spec=_spec(target_column="not_a_real_column"))
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    spec = await task_framing_service.propose_specification(
        db_session, dataset=ds, study_session_id=sid
    )
    assert spec.target_column is None  # hallucinated target dropped


@pytest.mark.asyncio
async def test_hallucinated_leakage_filtered(client, db_session, monkeypatch) -> None:
    _patch(
        monkeypatch,
        spec=_spec(
            possible_leakage_columns=["cancellation_date", "ghost_leak"],
            possible_leakage_reasons=[
                LeakageReason(column="cancellation_date", theorized="Real column, kept."),
                LeakageReason(column="ghost_leak", theorized="Hallucinated column, dropped."),
            ],
        ),
    )
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    spec = await task_framing_service.propose_specification(
        db_session, dataset=ds, study_session_id=sid
    )
    # Hallucinated leakage columns are dropped; only real ones survive.
    assert spec.possible_leakage_columns == ["cancellation_date"]
    # A reason for a hallucinated (filtered-out) leakage column is dropped too.
    assert [r.column for r in spec.possible_leakage_reasons] == ["cancellation_date"]


@pytest.mark.asyncio
async def test_leakage_reason_for_unflagged_column_is_dropped(client, db_session, monkeypatch) -> None:
    # The LLM may emit a reason for a column it didn't actually flag as leakage —
    # that reason should not survive even though the column itself is real.
    _patch(
        monkeypatch,
        spec=_spec(
            possible_leakage_columns=["cancellation_date"],
            possible_leakage_reasons=[
                LeakageReason(column="cancellation_date", theorized="Kept — flagged."),
                LeakageReason(column="monthly_spend", theorized="Dropped — not flagged."),
            ],
        ),
    )
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    spec = await task_framing_service.propose_specification(
        db_session, dataset=ds, study_session_id=sid
    )
    assert [r.column for r in spec.possible_leakage_reasons] == ["cancellation_date"]


# --- clarification path -------------------------------------------------------

@pytest.mark.asyncio
async def test_clarification_path(client, db_session, monkeypatch) -> None:
    _patch(
        monkeypatch,
        spec=_spec(
            clarification_required=True,
            clarification_question="Do you want to predict churn, or spend?",
        ),
    )
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.post(
        "/api/problem-specifications",
        json={"datasetId": ds.id, "studySessionId": sid, "businessQuestion": "What can I predict?"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["clarificationRequired"] is True
    assert body["clarificationQuestion"]
    # The run still completes successfully (clarification is a normal outcome).
    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run.status == "completed" and run.output_valid is True


# --- telemetry: agent/llm rows but NO chat_messages ---------------------------

@pytest.mark.asyncio
async def test_writes_telemetry_no_chat_message(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await task_framing_service.propose_specification(
        db_session, dataset=ds, study_session_id=sid
    )

    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run is not None and run.status == "completed" and run.output_valid is True
    assert run.agent_role == "task_framing"

    llm = await db_session.scalar(select(LlmCall).where(LlmCall.agent_run_id == run.id))
    assert llm is not None and llm.status == "completed"

    # The session is seeded with the Upload welcome at start; this agent itself must
    # add no chat turn, so exclude that seed from the count.
    msgs = (
        await db_session.execute(
            select(ChatMessage).where(
                ChatMessage.study_session_id == sid,
                ChatMessage.content != UPLOAD_WELCOME_TEXT,
            )
        )
    ).scalars().all()
    assert msgs == []


# --- dataset familiarity tone --------------------------------------------------

@pytest.mark.asyncio
async def test_uses_default_familiarity_tone_when_unrecorded(
    client, db_session, monkeypatch
) -> None:
    fake = _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await task_framing_service.propose_specification(
        db_session, dataset=ds, study_session_id=sid
    )

    # No DatasetFamiliarity row was recorded for this dataset — falls back to
    # the default (most-cautious) familiarity fragment.
    tone_message = fake.messages[1][1]
    assert DEFAULT_FAMILIARITY_TONE in tone_message


@pytest.mark.asyncio
@pytest.mark.parametrize("overall_familiarity", ["familiar", "somewhat_familiar", "unfamiliar"])
async def test_uses_the_dataset_familiarity_tone(
    client, db_session, monkeypatch, overall_familiarity
) -> None:
    fake = _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": overall_familiarity},
    )

    await task_framing_service.propose_specification(
        db_session, dataset=ds, study_session_id=sid
    )

    assert FAMILIARITY_TONE[overall_familiarity] in fake.messages[1][1]


# --- failure handling ---------------------------------------------------------

@pytest.mark.asyncio
async def test_invalid_structured_output_marks_run_failed(client, db_session, monkeypatch) -> None:
    class _Boom:
        async def ainvoke(self, _messages):
            raise ValueError("schema mismatch")

    monkeypatch.setattr(task_framing_service, "structured_model", lambda schema: _Boom())

    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(task_framing_service.TaskFramingError):
        await task_framing_service.propose_specification(
            db_session, dataset=ds, study_session_id=sid
        )
    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run.status == "failed" and run.output_valid is False


# --- endpoint wiring ----------------------------------------------------------

@pytest.mark.asyncio
async def test_endpoint_returns_specification(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.post(
        "/api/problem-specifications",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["taskType"] == "classification"
    assert body["targetColumn"] == "churned"
    assert body["predictionUnit"] == "customer"
    assert body["successPriority"] == "catch_more_positive_cases"


@pytest.mark.asyncio
async def test_endpoint_404_for_unknown_dataset(client) -> None:
    sid = await _start(client)
    resp = await client.post(
        "/api/problem-specifications",
        json={"datasetId": "dataset_nope", "studySessionId": sid},
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_endpoint_422_when_dataset_not_ready(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    ds.status = "uploading"
    db_session.add(ds)
    await db_session.commit()

    resp = await client.post(
        "/api/problem-specifications",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 422
