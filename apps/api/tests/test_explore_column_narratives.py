"""Explore column narratives service + endpoint tests (master §5.3).

The LLM (``structured_model``) and the WEKA MCP (``weka_mcp.call_tool``) are mocked.
Cover: the provenance-split narratives keyed by column with hallucinated-column
filtering, tone injection, full telemetry (and no chat_messages row), the two-cache
split (structured Explore cache + flat shared draft), failure handling, and the
endpoint wiring (200 / 404 / 502).
"""

from __future__ import annotations

import pytest
from glamli_contracts import ColumnNarrative, ColumnNarratives
from helpers import create_project, start_project_session
from sqlalchemy import select

from app.agents.tone import TONE_BY_EXPERTISE
from app.core import ids
from app.models.agent_outputs import ChatMessage
from app.models.agent_telemetry import AgentRun, LlmCall
from app.models.dataset import Dataset
from app.services import (
    column_description_draft_service,
    explore_column_narrative_draft_service,
    explore_column_narratives_service,
    weka_mcp,
)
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


_NARRATIVES = ColumnNarratives(
    narratives=[
        ColumnNarrative(
            column="sepallength",
            grounded="A sepal length measurement.",
            grounded_source="values",
            theorized="Likely a useful numeric predictor of the species.",
        ),
        # No grounded part — theorized only.
        ColumnNarrative(
            column="class",
            grounded=None,
            grounded_source=None,
            theorized="The species label used as the prediction target.",
        ),
        # Noise that must be filtered out:
        ColumnNarrative(column="not_a_real_column", theorized="Made up."),
    ]
)


class _FakeStructured:
    def __init__(self, narratives):
        self._narratives = narratives
        self.messages = None
        self.max_tokens = None  # captured from the structured_model call

    async def ainvoke(self, messages):
        self.messages = messages
        return self._narratives


def _patch(monkeypatch, narratives=_NARRATIVES) -> _FakeStructured:
    fake = _FakeStructured(narratives)

    def _fake_structured(schema, *, max_tokens=None):
        fake.max_tokens = max_tokens
        return fake

    monkeypatch.setattr(
        explore_column_narratives_service, "structured_model", _fake_structured
    )

    async def fake_call(tool, args):
        if tool == "weka_histogram":
            return {"attribute": "class", "type": "nominal", "bins": []}
        raise AssertionError(f"unexpected tool {tool}")

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)
    return fake


# --- descriptions + filtering --------------------------------------------------

@pytest.mark.asyncio
async def test_keeps_valid_columns_drops_hallucinated(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    narratives = await explore_column_narratives_service.generate_narratives(
        db_session, dataset=ds, study_session_id=sid
    )
    assert set(narratives.keys()) == {"sepallength", "class"}
    # Grounded/theorized are kept separate, with the source label on the grounded part.
    assert narratives["sepallength"] == {
        "grounded": "A sepal length measurement.",
        "grounded_source": "values",
        "theorized": "Likely a useful numeric predictor of the species.",
    }
    # A column with no grounded part comes back with nulls, not padding.
    assert narratives["class"] == {
        "grounded": None,
        "grounded_source": None,
        "theorized": "The species label used as the prediction target.",
    }


@pytest.mark.asyncio
async def test_requests_larger_token_cap(client, db_session, monkeypatch) -> None:
    """The split emits three fields per column, so the call must ask for the
    dedicated (larger) completion-token cap — otherwise a wide dataset truncates
    and the whole structured response fails to parse."""
    from app.config import settings

    fake = _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await explore_column_narratives_service.generate_narratives(
        db_session, dataset=ds, study_session_id=sid
    )

    assert fake.max_tokens == settings.llm_max_tokens_column_narratives
    assert fake.max_tokens > settings.llm_max_tokens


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

    await explore_column_narratives_service.generate_narratives(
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

    await explore_column_narratives_service.generate_narratives(
        db_session, dataset=ds, study_session_id=sid
    )

    assert FAMILIARITY_TONE[overall_familiarity] in fake.messages[1][1]


# --- two-cache split: structured Explore cache + flat shared draft ------------

@pytest.mark.asyncio
async def test_persists_structured_narratives_to_explore_cache(client, db_session, monkeypatch) -> None:
    """The structured narratives are written into the Explore-only cache so a
    reload can re-render the grounded/theorized split."""
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await explore_column_narratives_service.generate_narratives(
        db_session, dataset=ds, study_session_id=sid
    )

    row = await explore_column_narrative_draft_service.get_latest(db_session, ds.id)
    assert row is not None
    assert row.narratives["class"] == {
        "grounded": None,
        "grounded_source": None,
        "theorized": "The species label used as the prediction target.",
    }
    # Hallucinated columns are filtered before persisting.
    assert "not_a_real_column" not in row.narratives


@pytest.mark.asyncio
async def test_writes_flattened_text_to_shared_draft_cache(client, db_session, monkeypatch) -> None:
    """The shared column_description_drafts row (which /domain reads as flat
    strings) receives a flattened grounded-first string, NOT the structured shape —
    so Domain shows the fact only."""
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await explore_column_narratives_service.generate_narratives(
        db_session, dataset=ds, study_session_id=sid
    )

    row = await column_description_draft_service.get_latest(db_session, ds.id)
    assert row is not None
    # Every value is a plain string (Domain's contract), never a dict.
    assert all(isinstance(v, str) for v in row.descriptions.values())
    # Grounded-first: a column with a grounded fact keeps ONLY the fact (no theorized);
    # a column with no grounded fact falls back to its theorized text.
    assert row.descriptions["sepallength"] == "A sepal length measurement."
    assert row.descriptions["class"] == "The species label used as the prediction target."
    assert "not_a_real_column" not in row.descriptions


@pytest.mark.asyncio
async def test_read_through_skips_llm_when_explore_cache_exists(client, db_session, monkeypatch) -> None:
    """A second call with an Explore draft already cached returns it WITHOUT
    invoking the LLM."""
    fake = _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    # Pre-seed the Explore-only structured cache as a prior /explore run would.
    seeded = {
        "sepallength": {
            "grounded": None,
            "grounded_source": None,
            "theorized": "pre-seeded sepal",
        },
        "class": {
            "grounded": None,
            "grounded_source": None,
            "theorized": "pre-seeded target",
        },
    }
    await explore_column_narrative_draft_service.save(
        db_session, dataset=ds, study_session_id=sid, narratives=seeded
    )
    fake.messages = None  # reset the LLM-call spy

    narratives = await explore_column_narratives_service.generate_narratives(
        db_session, dataset=ds, study_session_id=sid
    )

    assert narratives == seeded
    # The LLM was never invoked (ainvoke would have set fake.messages).
    assert fake.messages is None
    # No agent run recorded either — the whole telemetry block is skipped on a hit.
    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run is None


# --- telemetry: agent/llm rows but NO chat_messages ---------------------------

@pytest.mark.asyncio
async def test_writes_telemetry_no_chat_message(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await explore_column_narratives_service.generate_narratives(
        db_session, dataset=ds, study_session_id=sid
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

    monkeypatch.setattr(
        explore_column_narratives_service, "structured_model", lambda schema, **_kwargs: _Boom()
    )

    async def fake_call(tool, args):
        return {"attribute": "class", "type": "nominal", "bins": []}

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)

    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(explore_column_narratives_service.ExploreColumnNarrativesError):
        await explore_column_narratives_service.generate_narratives(
            db_session, dataset=ds, study_session_id=sid
        )
    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run.status == "failed" and run.output_valid is False


# --- endpoint wiring ----------------------------------------------------------

@pytest.mark.asyncio
async def test_endpoint_returns_descriptions(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.post(
        "/api/explore-column-narratives",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["descriptions"]["class"] == {
        "grounded": None,
        "groundedSource": None,
        "theorized": "The species label used as the prediction target.",
    }
    assert body["descriptions"]["sepallength"]["groundedSource"] == "values"
    assert "not_a_real_column" not in body["descriptions"]


@pytest.mark.asyncio
async def test_endpoint_404_for_unknown_dataset(client) -> None:
    sid = await _start(client)
    resp = await client.post(
        "/api/explore-column-narratives",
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
        explore_column_narratives_service, "structured_model", lambda schema, **_kwargs: _NotConfigured()
    )

    async def fake_call(tool, args):
        return {"attribute": "class", "type": "nominal", "bins": []}

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)

    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.post(
        "/api/explore-column-narratives",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 502
