"""Feature explanations service + endpoint tests (plan 08 follow-up, master §8 Stage 3).

The LLM (``structured_model``) is mocked; no WEKA tool is called (explanations are built
from the stored profile). Cover: structured-output validity, hallucinated-column dropping,
one entry per real column, telemetry rows (no chat_messages — this surface persists none),
the real-value example (regression-guarding the placeholder bug), failure handling, and the
endpoint wiring (200 / 404 / 422).
"""

from __future__ import annotations

import pytest
from glamli_contracts import FeatureExplanation, FeatureExplanations
from helpers import start_project_session
from sqlalchemy import select

from app.core import ids
from app.models.agent_outputs import ChatMessage
from app.models.agent_telemetry import AgentRun, LlmCall
from app.models.dataset import Dataset
from app.services import feature_explanations_service
from app.services.dataset_familiarity_service import DEFAULT_FAMILIARITY_TONE, FAMILIARITY_TONE
from app.services.study_service import UPLOAD_WELCOME_TEXT


async def _start(client) -> str:
    return await start_project_session(client)


async def _ready_dataset(db_session, study_session_id: str) -> Dataset:
    ds = Dataset(
        id=ids.new_dataset_id(),
        study_session_id=study_session_id,
        weka_name=f"{study_session_id}_dataset_001",
        original_filename="bank-full.csv",
        size_bytes=100,
        status="ready",
        num_instances=1000,
        num_attributes=3,
        class_attribute="y",
        attributes=[
            {"name": "age", "type": "numeric"},
            # A real categorical column with real values — exercises the example path.
            {
                "name": "education",
                "type": "nominal",
                "values": ["primary", "secondary", "tertiary", "unknown"],
            },
            {"name": "y", "type": "nominal", "values": ["yes", "no"]},
        ],
        summary=None,
        preview=[],
    )
    db_session.add(ds)
    await db_session.commit()
    await db_session.refresh(ds)
    return ds


_EXPLANATIONS = FeatureExplanations(
    explanations=[
        FeatureExplanation(
            column="age",
            treatment_label="Numeric feature",
            explanation="Age is a number the model can use directly.",
            example="23, 41, 67",
        ),
        FeatureExplanation(
            column="education",
            treatment_label="One-hot encoded",
            explanation="Education is a category, so it becomes separate true/false columns.",
            example="primary, secondary, tertiary",
        ),
        FeatureExplanation(
            column="y",
            treatment_label="Prediction target",
            explanation="This is the answer the model tries to predict.",
            example="yes, no",
        ),
        # Noise that must be filtered out:
        FeatureExplanation(
            column="not_a_real_column",
            treatment_label="Numeric feature",
            explanation="Should be dropped.",
        ),
    ]
)


class _FakeStructured:
    def __init__(self, result):
        self._result = result
        self.messages = None
        self.max_tokens = None

    async def ainvoke(self, messages):
        self.messages = messages
        return self._result


def _patch(monkeypatch, result=_EXPLANATIONS) -> _FakeStructured:
    fake = _FakeStructured(result)

    def _fake_structured(schema, *, max_tokens=None):
        fake.max_tokens = max_tokens
        return fake

    monkeypatch.setattr(feature_explanations_service, "structured_model", _fake_structured)
    return fake


# --- validity + filtering -----------------------------------------------------

@pytest.mark.asyncio
async def test_one_entry_per_real_column(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    explanations = await feature_explanations_service.generate_explanations(
        db_session, dataset=ds, study_session_id=sid
    )
    # Real columns kept, hallucinated dropped; keyed by column name.
    assert set(explanations.keys()) == {"age", "education", "y"}
    assert explanations["education"].treatment_label == "One-hot encoded"
    # The example is grounded in the dataset's REAL categories (placeholder-bug guard):
    # never the mock telco values ("Month-to-month"), always the real education levels.
    assert "primary" in explanations["education"].example
    assert "Month-to-month" not in (explanations["education"].example or "")


@pytest.mark.asyncio
async def test_blank_explanations_are_dropped(client, db_session, monkeypatch) -> None:
    result = FeatureExplanations(
        explanations=[
            FeatureExplanation(column="age", treatment_label="Numeric feature", explanation="   "),
            FeatureExplanation(
                column="education",
                treatment_label="One-hot encoded",
                explanation="Education becomes separate true/false columns.",
            ),
        ]
    )
    _patch(monkeypatch, result=result)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    explanations = await feature_explanations_service.generate_explanations(
        db_session, dataset=ds, study_session_id=sid
    )
    assert set(explanations.keys()) == {"education"}  # blank explanation dropped


# --- telemetry rows (and NO chat_messages) ------------------------------------

@pytest.mark.asyncio
async def test_writes_telemetry_no_chat_message(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await feature_explanations_service.generate_explanations(
        db_session, dataset=ds, study_session_id=sid
    )

    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run is not None and run.status == "completed" and run.output_valid is True
    assert run.agent_role == "task_framing"

    llm = await db_session.scalar(select(LlmCall).where(LlmCall.agent_run_id == run.id))
    assert llm is not None and llm.status == "completed"

    # This surface seeds no welcome and persists no transcript turn: only the Upload
    # welcome (seeded at session start) should exist.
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

    await feature_explanations_service.generate_explanations(
        db_session, dataset=ds, study_session_id=sid
    )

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

    await feature_explanations_service.generate_explanations(
        db_session, dataset=ds, study_session_id=sid
    )

    assert FAMILIARITY_TONE[overall_familiarity] in fake.messages[1][1]


@pytest.mark.asyncio
async def test_requests_larger_token_cap(client, db_session, monkeypatch) -> None:
    """One multi-sentence explanation per column in a single response, so the call must
    ask for the dedicated (larger) completion-token cap — at the default cap a wide
    dataset (e.g. bank-full, ~17 columns) truncates mid-JSON and the endpoint 422s
    (LengthFinishReasonError). Mirrors the column-narratives cap test."""
    from app.config import settings

    fake = _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await feature_explanations_service.generate_explanations(
        db_session, dataset=ds, study_session_id=sid
    )

    assert fake.max_tokens == settings.llm_max_tokens_feature_explanations
    assert fake.max_tokens > settings.llm_max_tokens


# --- failure handling ---------------------------------------------------------

@pytest.mark.asyncio
async def test_invalid_structured_output_marks_run_failed(client, db_session, monkeypatch) -> None:
    class _Boom:
        async def ainvoke(self, _messages):
            raise ValueError("schema mismatch")

    monkeypatch.setattr(
        feature_explanations_service,
        "structured_model",
        lambda schema, *, max_tokens=None: _Boom(),
    )

    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(feature_explanations_service.FeatureExplanationsError):
        await feature_explanations_service.generate_explanations(
            db_session, dataset=ds, study_session_id=sid
        )
    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run.status == "failed" and run.output_valid is False


# --- endpoint wiring ----------------------------------------------------------

@pytest.mark.asyncio
async def test_endpoint_returns_explanations(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.post(
        "/api/feature-explanations",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert set(body["explanations"].keys()) == {"age", "education", "y"}
    assert body["explanations"]["education"]["treatmentLabel"] == "One-hot encoded"
    assert "primary" in body["explanations"]["education"]["example"]
    assert "not_a_real_column" not in body["explanations"]


@pytest.mark.asyncio
async def test_endpoint_404_for_unknown_dataset(client) -> None:
    sid = await _start(client)
    resp = await client.post(
        "/api/feature-explanations",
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
        "/api/feature-explanations",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 422
