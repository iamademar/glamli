"""Column descriptions service + endpoint tests (plan 07 follow-up, master §8 Stage 2).

Column text is drafted by delegating to the shared column-narratives agent, so these tests
mock ``explore_column_narratives_service.generate_narratives`` (returning the structured
``{column: {grounded, grounded_source, theorized}}`` map) and let the real grounded-first
flatten run. Cover: grounded-first notes, the once-only Domain welcome seeded into the
thread (lead + task-type tail, no duplicate, surfaced by GET /api/chat-messages), failure
handling, and the endpoint wiring (200 / 404 / 422).
"""

from __future__ import annotations

import pytest
from glamli_contracts import ColumnNarrative, ColumnNarratives
from helpers import start_project_session
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.core import ids
from app.models.agent_outputs import ChatMessage
from app.models.agent_telemetry import AgentRun, LlmCall
from app.models.dataset import Dataset
from app.services import (
    column_description_draft_service,
    column_descriptions_service,
    explore_column_narrative_draft_service,
    explore_column_narratives_service,
    weka_mcp,
)
from app.services.column_descriptions_service import DOMAIN_WELCOME_LEAD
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


# Column text is drafted by the shared narratives agent. grounded is the fact the flat
# /domain note uses; theorized is the backstop when grounded is null (churned below).
_NARRATIVES = ColumnNarratives(
    narratives=[
        ColumnNarrative(
            column="customer_id",
            grounded="A unique id for each customer.",
            grounded_source="values",
            theorized="Likely an identifier, not a predictor.",
        ),
        ColumnNarrative(
            column="monthly_spend",
            grounded="What the customer pays per month.",
            grounded_source="values",
            theorized="Higher spend may relate to retention.",
        ),
        # No grounded fact → the flattened note falls back to theorized.
        ColumnNarrative(column="churned", theorized="Whether the customer left."),
        # Noise that must be filtered out (not a real column):
        ColumnNarrative(column="not_a_real_column", theorized="Should be dropped."),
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


def _patch(monkeypatch, result=_NARRATIVES) -> _FakeStructured:
    """Drafting delegates to the narratives agent, so patch ITS structured_model + the
    WEKA prefetch. The real generate_narratives (with telemetry) and the real
    grounded-first flatten then run."""
    fake = _FakeStructured(result)

    def _fake_structured(schema, *, max_tokens=None):
        fake.max_tokens = max_tokens
        return fake

    monkeypatch.setattr(
        explore_column_narratives_service, "structured_model", _fake_structured
    )

    async def fake_call(tool, args):
        if tool == "weka_histogram":
            return {"attribute": "churned", "type": "nominal", "bins": []}
        raise AssertionError(f"unexpected tool {tool}")

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)
    return fake


# --- validity + filtering -----------------------------------------------------

@pytest.mark.asyncio
async def test_one_note_per_real_column(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    result = await column_descriptions_service.generate_descriptions(
        db_session, dataset=ds, study_session_id=sid
    )
    descriptions = result.descriptions
    # Real columns kept, hallucinated dropped.
    assert set(descriptions.keys()) == {"customer_id", "monthly_spend", "churned"}
    # Grounded-first: a column with a grounded fact shows the FACT only (no theorized).
    assert descriptions["customer_id"] == "A unique id for each customer."
    # A column with no grounded fact falls back to the theorized text.
    assert descriptions["churned"] == "Whether the customer left."
    # First call seeds the welcome and reports it back for the client to inject once.
    assert result.welcome_created is True
    assert result.welcome_text is not None
    assert result.welcome_text.startswith(DOMAIN_WELCOME_LEAD)


@pytest.mark.asyncio
async def test_blank_notes_are_dropped(client, db_session, monkeypatch) -> None:
    # A narrative with a blank theorized (the always-present part) is dropped upstream,
    # so its column gets no drafted note.
    result = ColumnNarratives(
        narratives=[
            ColumnNarrative(column="customer_id", theorized="   "),
            ColumnNarrative(column="churned", theorized="Whether the customer left."),
        ]
    )
    _patch(monkeypatch, result=result)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    result = await column_descriptions_service.generate_descriptions(
        db_session, dataset=ds, study_session_id=sid
    )
    assert set(result.descriptions.keys()) == {"churned"}  # blank note dropped


# --- telemetry rows + the seeded Domain welcome -------------------------------

async def _non_upload_messages(db_session, sid: str) -> list[ChatMessage]:
    """Session chat turns excluding the Upload welcome seeded at session start."""
    return list(
        (
            await db_session.execute(
                select(ChatMessage).where(
                    ChatMessage.study_session_id == sid,
                    ChatMessage.content != UPLOAD_WELCOME_TEXT,
                )
            )
        )
        .scalars()
        .all()
    )


@pytest.mark.asyncio
async def test_writes_telemetry_and_domain_welcome(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await column_descriptions_service.generate_descriptions(
        db_session, dataset=ds, study_session_id=sid
    )

    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run is not None and run.status == "completed" and run.output_valid is True
    # Drafting delegates to the shared narratives agent (ASSISTANT_CHAT role).
    assert run.agent_role == "assistant_chat"

    llm = await db_session.scalar(select(LlmCall).where(LlmCall.agent_run_id == run.id))
    assert llm is not None and llm.status == "completed"

    # Besides the Upload welcome (seeded at start), this call seeds exactly the Domain
    # welcome — the drafted notes themselves are not transcript turns.
    msgs = await _non_upload_messages(db_session, sid)
    assert len(msgs) == 1
    welcome = msgs[0]
    assert welcome.role == "assistant"
    assert welcome.kind == "welcome"
    assert welcome.stage == "domain"
    assert welcome.agent_role == "domain_welcome"
    assert welcome.content.startswith(DOMAIN_WELCOME_LEAD)


@pytest.mark.asyncio
async def test_domain_miss_fills_both_caches_so_explore_is_a_hit(
    client, db_session, monkeypatch
) -> None:
    # Drafting on /domain (a cache miss) goes through the shared narratives agent, which
    # write-saves BOTH the flat column_description_drafts row Domain reads AND the
    # structured explore_column_narrative_drafts row — so a later /explore visit is a hit.
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await column_descriptions_service.generate_descriptions(
        db_session, dataset=ds, study_session_id=sid
    )

    flat = await column_description_draft_service.get_latest(db_session, ds.id)
    assert flat is not None
    # Grounded-first flat notes for /domain.
    assert flat.descriptions["customer_id"] == "A unique id for each customer."

    structured = await explore_column_narrative_draft_service.get_latest(db_session, ds.id)
    assert structured is not None
    # The structured split is preserved for the /explore modal.
    assert structured.narratives["customer_id"]["grounded"] == "A unique id for each customer."
    assert (
        structured.narratives["customer_id"]["theorized"]
        == "Likely an identifier, not a predictor."
    )


@pytest.mark.asyncio
async def test_generate_seeds_one_domain_welcome(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await column_descriptions_service.generate_descriptions(
        db_session, dataset=ds, study_session_id=sid
    )

    welcomes = list(
        (
            await db_session.execute(
                select(ChatMessage).where(
                    ChatMessage.study_session_id == sid,
                    ChatMessage.kind == "welcome",
                    ChatMessage.stage == "domain",
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(welcomes) == 1
    assert welcomes[0].content.startswith(DOMAIN_WELCOME_LEAD)


@pytest.mark.asyncio
async def test_generate_does_not_duplicate_domain_welcome(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    # The front end may call this more than once (StrictMode double-mount, retries):
    # the unique index keeps the welcome to a single row, and only the first call
    # reports welcome_created (so the client injects exactly one bubble).
    first = await column_descriptions_service.generate_descriptions(
        db_session, dataset=ds, study_session_id=sid
    )
    second = await column_descriptions_service.generate_descriptions(
        db_session, dataset=ds, study_session_id=sid
    )
    assert first.welcome_created is True and first.welcome_text is not None
    assert second.welcome_created is False and second.welcome_text is None

    msgs = await _non_upload_messages(db_session, sid)
    assert len(msgs) == 1
    assert msgs[0].kind == "welcome" and msgs[0].stage == "domain"


@pytest.mark.asyncio
async def test_welcome_unique_index_rejects_second_row(client, db_session, monkeypatch) -> None:
    """The partial unique index — not the SELECT pre-check — is the atomic backstop:
    a second welcome row for the same (session, stage) is rejected by the DB even if a
    racing caller bypasses the existence guard."""
    _patch(monkeypatch)
    sid = await _start(client)
    await column_descriptions_service.generate_descriptions(
        db_session, dataset=await _ready_dataset(db_session, sid), study_session_id=sid
    )

    db_session.add(
        ChatMessage(
            id=ids.new_chat_message_id(),
            study_session_id=sid,
            role="assistant",
            stage="domain",
            agent_role="domain_welcome",
            kind="welcome",
            content="a duplicate welcome",
        )
    )
    with pytest.raises(IntegrityError):
        await db_session.commit()
    await db_session.rollback()


@pytest.mark.asyncio
async def test_domain_welcome_tail_classification(client, db_session, monkeypatch) -> None:
    # The default fixture's class column (`churned`) is nominal → classification tail.
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await column_descriptions_service.generate_descriptions(
        db_session, dataset=ds, study_session_id=sid
    )

    msgs = await _non_upload_messages(db_session, sid)
    assert "Classification looks likely" in msgs[0].content


@pytest.mark.asyncio
async def test_domain_welcome_tail_regression(client, db_session, monkeypatch) -> None:
    # A numeric class column → regression tail.
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    ds.class_attribute = "monthly_spend"  # numeric in the fixture
    db_session.add(ds)
    await db_session.commit()
    await column_descriptions_service.generate_descriptions(
        db_session, dataset=ds, study_session_id=sid
    )

    msgs = await _non_upload_messages(db_session, sid)
    assert "Regression looks likely" in msgs[0].content


@pytest.mark.asyncio
async def test_chat_messages_includes_domain_welcome(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.post(
        "/api/column-descriptions",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 200

    # The persisted welcome passes the GET /api/chat-messages kind allowlist and is
    # tagged to the domain stage, so the panel re-hydrates it on /domain.
    history = await client.get(f"/api/chat-messages?studySessionId={sid}")
    assert history.status_code == 200
    rows = history.json()["messages"]
    domain_welcomes = [
        m
        for m in rows
        if m["role"] == "assistant"
        and m["stage"] == "domain"
        and m["content"].startswith(DOMAIN_WELCOME_LEAD)
    ]
    assert len(domain_welcomes) == 1


# --- dataset familiarity tone --------------------------------------------------

@pytest.mark.asyncio
async def test_uses_default_familiarity_tone_when_unrecorded(
    client, db_session, monkeypatch
) -> None:
    fake = _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await column_descriptions_service.generate_descriptions(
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

    await column_descriptions_service.generate_descriptions(
        db_session, dataset=ds, study_session_id=sid
    )

    assert FAMILIARITY_TONE[overall_familiarity] in fake.messages[1][1]


# --- failure handling ---------------------------------------------------------

@pytest.mark.asyncio
async def test_invalid_structured_output_marks_run_failed(client, db_session, monkeypatch) -> None:
    class _Boom:
        async def ainvoke(self, _messages):
            raise ValueError("schema mismatch")

    # A failure in the delegated narratives agent surfaces as ColumnDescriptionsError and
    # marks the (narratives) agent run failed.
    monkeypatch.setattr(
        explore_column_narratives_service,
        "structured_model",
        lambda schema, *, max_tokens=None: _Boom(),
    )

    async def fake_call(tool, args):
        return {"attribute": "churned", "type": "nominal", "bins": []}

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)

    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(column_descriptions_service.ColumnDescriptionsError):
        await column_descriptions_service.generate_descriptions(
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
        "/api/column-descriptions",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["descriptions"]["churned"] == "Whether the customer left."
    assert "not_a_real_column" not in body["descriptions"]
    # First call returns the welcome for the client to inject once.
    assert body["welcomeCreated"] is True
    assert body["welcomeText"].startswith(DOMAIN_WELCOME_LEAD)

    # A second call (same session) must not re-offer the welcome — it already lives in
    # the transcript and is loaded by GET /api/chat-messages on refresh.
    again = await client.post(
        "/api/column-descriptions",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert again.status_code == 200
    again_body = again.json()
    assert again_body["welcomeCreated"] is False
    assert again_body["welcomeText"] is None


@pytest.mark.asyncio
async def test_endpoint_404_for_unknown_dataset(client) -> None:
    sid = await _start(client)
    resp = await client.post(
        "/api/column-descriptions",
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
        "/api/column-descriptions",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 422
