"""Type-tab follow-up questions service + endpoint tests (Domain column modal).

The LLM (``structured_model``) and the WEKA MCP (``weka_mcp.call_tool``) are mocked,
mirroring ``test_explore_questions.py``. Cover: the per-type prompt scoping (the whole
point of this agent), unknown-column rejection before any LLM spend, the question cap
and de-duplication, telemetry (and no chat_messages row), failure handling, and the
endpoint wiring (200 / 404 / 422 / 502).
"""

from __future__ import annotations

import pytest
from glamli_contracts import TypeQuestions
from helpers import start_project_session
from sqlalchemy import select

from app.core import ids
from app.models.agent_outputs import ChatMessage
from app.models.agent_telemetry import AgentRun, LlmCall
from app.models.dataset import Dataset
from app.services import type_questions_service, weka_mcp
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
        summary=[{"name": "sepallength", "type": "numeric", "numeric": {"min": 4.3}}],
        preview=[[5.1, "a"], [4.9, "b"]],
    )
    db_session.add(ds)
    await db_session.commit()
    await db_session.refresh(ds)
    return ds


_QUESTIONS = TypeQuestions(
    questions=[
        "Why is sepallength left as a raw number?",
        "What would grouping sepallength change?",
    ]
)


class _FakeStructured:
    def __init__(self, result):
        self._result = result
        self.messages = None

    async def ainvoke(self, messages):
        self.messages = messages
        return self._result


def _patch(monkeypatch, result=_QUESTIONS) -> _FakeStructured:
    fake = _FakeStructured(result)
    monkeypatch.setattr(type_questions_service, "structured_model", lambda schema: fake)

    async def fake_call(tool, args):
        if tool == "weka_histogram":
            return {"attribute": "class", "type": "nominal", "bins": []}
        raise AssertionError(f"unexpected tool {tool}")

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)
    return fake


# --- the per-type scoping (why this agent exists) -----------------------------

@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("weka_type", "expected"),
    [
        ("numeric", "no transformation"),
        ("nominal_binned", "equal-width ranges / equal-size groups"),
        ("nominal", "'other' category"),
    ],
)
async def test_prompt_describes_the_selected_cast(
    client, db_session, monkeypatch, weka_type, expected
) -> None:
    """The human turn must describe the controls for the type actually selected —
    otherwise the model writes generic questions and the feature is pointless."""
    fake = _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await type_questions_service.generate_questions(
        db_session,
        dataset=ds,
        column="sepallength",
        weka_type=weka_type,
        study_session_id=sid,
    )

    human = fake.messages[2][1]
    assert expected in human
    # The column under inspection is named, so the questions can reference it.
    assert "sepallength" in human


@pytest.mark.asyncio
async def test_unknown_type_still_generates_with_a_generic_cast_note(
    client, db_session, monkeypatch
) -> None:
    """A type with no tuning controls (text/date) must not crash — the tab still shows
    the dropdown, so questions about the choice itself remain useful."""
    fake = _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    questions = await type_questions_service.generate_questions(
        db_session, dataset=ds, column="class", weka_type="date", study_session_id=sid
    )
    assert questions == list(_QUESTIONS.questions)
    assert "no further controls to tune" in fake.messages[2][1]


# --- column validation (before any LLM spend) ---------------------------------

@pytest.mark.asyncio
async def test_unknown_column_rejected_without_calling_the_llm(
    client, db_session, monkeypatch
) -> None:
    class _NeverCalled:
        async def ainvoke(self, _messages):
            raise AssertionError("the LLM must not be called for an unknown column")

    monkeypatch.setattr(
        type_questions_service, "structured_model", lambda schema: _NeverCalled()
    )
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    with pytest.raises(type_questions_service.UnknownColumnError):
        await type_questions_service.generate_questions(
            db_session,
            dataset=ds,
            column="not_a_real_column",
            weka_type="numeric",
            study_session_id=sid,
        )


# --- cap + de-duplication -----------------------------------------------------

@pytest.mark.asyncio
async def test_caps_and_dedupes_questions(client, db_session, monkeypatch) -> None:
    noisy = TypeQuestions(
        questions=["Q1?", "Q1?", "  ", "Q2?", "Q3?", "Q4?", "Q5?"]
    )
    _patch(monkeypatch, result=noisy)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    questions = await type_questions_service.generate_questions(
        db_session,
        dataset=ds,
        column="sepallength",
        weka_type="numeric",
        study_session_id=sid,
    )
    assert questions == ["Q1?", "Q2?", "Q3?"]
    assert len(questions) == type_questions_service._MAX_QUESTIONS


# --- telemetry: agent/llm rows but NO chat_messages ---------------------------

@pytest.mark.asyncio
async def test_writes_telemetry_no_chat_message(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await type_questions_service.generate_questions(
        db_session,
        dataset=ds,
        column="sepallength",
        weka_type="numeric",
        study_session_id=sid,
    )

    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run is not None and run.status == "completed" and run.output_valid is True

    llm = await db_session.scalar(select(LlmCall).where(LlmCall.agent_run_id == run.id))
    assert llm is not None and llm.status == "completed"

    msgs = (
        await db_session.execute(
            select(ChatMessage).where(
                ChatMessage.study_session_id == sid,
                ChatMessage.content != UPLOAD_WELCOME_TEXT,
            )
        )
    ).scalars().all()
    assert msgs == []


# --- failure handling ---------------------------------------------------------

@pytest.mark.asyncio
async def test_llm_failure_marks_run_failed(client, db_session, monkeypatch) -> None:
    class _Boom:
        async def ainvoke(self, _messages):
            raise ValueError("schema mismatch")

    monkeypatch.setattr(type_questions_service, "structured_model", lambda schema: _Boom())

    async def fake_call(tool, args):
        return {"attribute": "class", "type": "nominal", "bins": []}

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)

    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(type_questions_service.TypeQuestionsError):
        await type_questions_service.generate_questions(
            db_session,
            dataset=ds,
            column="sepallength",
            weka_type="numeric",
            study_session_id=sid,
        )
    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run.status == "failed" and run.output_valid is False


# --- endpoint wiring ----------------------------------------------------------

@pytest.mark.asyncio
async def test_endpoint_returns_questions(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.post(
        "/api/type-questions",
        json={
            "datasetId": ds.id,
            "studySessionId": sid,
            "column": "sepallength",
            "wekaType": "numeric",
        },
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["questions"] == list(_QUESTIONS.questions)


@pytest.mark.asyncio
async def test_endpoint_404_for_unknown_dataset(client) -> None:
    sid = await _start(client)
    resp = await client.post(
        "/api/type-questions",
        json={
            "datasetId": "dataset_nope",
            "studySessionId": sid,
            "column": "sepallength",
            "wekaType": "numeric",
        },
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_endpoint_422_for_unknown_column(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.post(
        "/api/type-questions",
        json={
            "datasetId": ds.id,
            "studySessionId": sid,
            "column": "not_a_real_column",
            "wekaType": "numeric",
        },
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_endpoint_502_when_llm_not_configured(client, db_session, monkeypatch) -> None:
    from app.agents.llm import LLMNotConfigured

    class _NotConfigured:
        async def ainvoke(self, _messages):
            raise LLMNotConfigured("no backend")

    monkeypatch.setattr(
        type_questions_service, "structured_model", lambda schema: _NotConfigured()
    )

    async def fake_call(tool, args):
        return {"attribute": "class", "type": "nominal", "bins": []}

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)

    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.post(
        "/api/type-questions",
        json={
            "datasetId": ds.id,
            "studySessionId": sid,
            "column": "sepallength",
            "wekaType": "numeric",
        },
    )
    assert resp.status_code == 502
