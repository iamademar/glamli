"""Explore follow-up questions service + endpoint tests (master §5.3, §11).

The LLM (``structured_model``) and the WEKA MCP (``weka_mcp.call_tool``) are mocked.
Cover: questions grouped by scope, hallucinated-column + bad-tile filtering, the
per-key cap, full telemetry (and no chat_messages row), failure handling, and the
endpoint wiring (200 / 404 / 502).
"""

from __future__ import annotations

import pytest
from glamli_contracts import ExploreFollowUps, ExploreQuestion
from helpers import create_project, start_project_session
from sqlalchemy import select

from app.agents.roles import AgentRole, is_allowed
from app.agents.tone import TONE_BY_EXPERTISE
from app.core import ids
from app.models.agent_outputs import ChatMessage
from app.models.agent_telemetry import AgentRun, LlmCall
from app.models.dataset import Dataset
from app.services import explore_questions_service, weka_mcp
from app.services.dataset_familiarity_service import DEFAULT_FAMILIARITY_TONE, FAMILIARITY_TONE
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


_FOLLOW_UPS = ExploreFollowUps(
    questions=[
        ExploreQuestion(scope="column", key="sepallength", question="What does `sepallength` measure?"),
        ExploreQuestion(scope="column", key="class", question="Why is `class` the target?"),
        ExploreQuestion(scope="tile", key="rows", question="Is 150 rows enough?"),
        ExploreQuestion(scope="tile", key="missing", question="Are any values missing?"),
        # Noise that must be filtered out:
        ExploreQuestion(scope="column", key="not_a_real_column", question="What is this?"),
        ExploreQuestion(scope="tile", key="not_a_tile", question="Huh?"),
    ]
)


class _FakeStructured:
    def __init__(self, follow_ups):
        self._follow_ups = follow_ups
        self.messages = None

    async def ainvoke(self, messages):
        self.messages = messages
        return self._follow_ups


def _patch(monkeypatch, follow_ups=_FOLLOW_UPS) -> _FakeStructured:
    fake = _FakeStructured(follow_ups)
    monkeypatch.setattr(
        explore_questions_service,
        "structured_model",
        lambda schema: fake,
    )

    async def fake_call(tool, args):
        if tool == "weka_histogram":
            return {"attribute": "class", "type": "nominal", "bins": []}
        raise AssertionError(f"unexpected tool {tool}")

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)
    return fake


# --- read-only allowlist (reuses ASSISTANT_CHAT) ------------------------------

def test_explore_questions_uses_read_only_allowlist():
    for tool in ("weka_train", "weka_predict", "weka_upload_dataset"):
        assert not is_allowed(AgentRole.ASSISTANT_CHAT, tool)
    assert is_allowed(AgentRole.ASSISTANT_CHAT, "weka_histogram")


# --- grouping + filtering -----------------------------------------------------

@pytest.mark.asyncio
async def test_groups_and_filters(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    grouped = await explore_questions_service.generate_questions(
        db_session, dataset=ds, study_session_id=sid
    )
    # Real columns kept; hallucinated column dropped.
    assert set(grouped["columns"].keys()) == {"sepallength", "class"}
    assert grouped["columns"]["sepallength"] == ["What does `sepallength` measure?"]
    # Valid tiles kept; unknown tile dropped.
    assert set(grouped["tiles"].keys()) == {"rows", "missing"}


@pytest.mark.asyncio
@pytest.mark.parametrize("ml_expertise", ["beginner", "intermediate", "advanced"])
async def test_uses_the_signed_up_users_tone(client, db_session, monkeypatch, ml_expertise) -> None:
    fake = _patch(monkeypatch)
    resp = await client.post("/api/auth/anonymous", json={"mlExpertise": ml_expertise})
    assert resp.status_code == 201, resp.text
    project = await create_project(client)
    opened = await client.post(f"/api/projects/{project['id']}/open")
    sid = opened.json()["id"]
    ds = await _ready_dataset(db_session, sid)

    await explore_questions_service.generate_questions(
        db_session, dataset=ds, study_session_id=sid
    )

    tone_message = fake.messages[1][1]
    assert TONE_BY_EXPERTISE[ml_expertise] in tone_message
    # No DatasetFamiliarity row was recorded for this dataset — falls back to
    # the default (most-cautious) familiarity fragment.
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

    await explore_questions_service.generate_questions(
        db_session, dataset=ds, study_session_id=sid
    )

    assert FAMILIARITY_TONE[overall_familiarity] in fake.messages[1][1]


@pytest.mark.asyncio
async def test_caps_questions_per_key(client, db_session, monkeypatch) -> None:
    many = ExploreFollowUps(
        questions=[
            ExploreQuestion(scope="column", key="class", question=f"Q{i}?")
            for i in range(5)
        ]
    )
    _patch(monkeypatch, follow_ups=many)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    grouped = await explore_questions_service.generate_questions(
        db_session, dataset=ds, study_session_id=sid
    )
    assert len(grouped["columns"]["class"]) == explore_questions_service._MAX_PER_KEY


# --- telemetry: agent/llm rows but NO chat_messages ---------------------------

@pytest.mark.asyncio
async def test_writes_telemetry_no_chat_message(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await explore_questions_service.generate_questions(
        db_session, dataset=ds, study_session_id=sid
    )

    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run is not None and run.status == "completed" and run.output_valid is True

    llm = await db_session.scalar(select(LlmCall).where(LlmCall.agent_run_id == run.id))
    assert llm is not None and llm.status == "completed"

    # These are UI affordances, not transcript turns — nothing persisted to chat_messages
    # beyond the Upload welcome seeded at session start, which we exclude here.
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

    monkeypatch.setattr(
        explore_questions_service, "structured_model", lambda schema: _Boom()
    )

    async def fake_call(tool, args):
        return {"attribute": "class", "type": "nominal", "bins": []}

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)

    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(explore_questions_service.ExploreQuestionsError):
        await explore_questions_service.generate_questions(
            db_session, dataset=ds, study_session_id=sid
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
        "/api/explore-questions",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["columns"]["class"] == ["Why is `class` the target?"]
    assert body["tiles"]["rows"] == ["Is 150 rows enough?"]


@pytest.mark.asyncio
async def test_endpoint_404_for_unknown_dataset(client) -> None:
    sid = await _start(client)
    resp = await client.post(
        "/api/explore-questions",
        json={"datasetId": "dataset_nope", "studySessionId": sid},
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_endpoint_502_when_llm_not_configured(client, db_session, monkeypatch) -> None:
    from app.agents.llm import LLMNotConfigured

    class _NotConfigured:
        async def ainvoke(self, _messages):
            raise LLMNotConfigured("no backend")

    monkeypatch.setattr(
        explore_questions_service, "structured_model", lambda schema: _NotConfigured()
    )

    async def fake_call(tool, args):
        return {"attribute": "class", "type": "nominal", "bins": []}

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)

    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.post(
        "/api/explore-questions",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 502
