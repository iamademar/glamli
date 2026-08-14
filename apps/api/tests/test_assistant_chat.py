"""Assistant Chat service + endpoint tests (master §5, §11).

The LLM (``chat_completion``) and the WEKA MCP (``weka_mcp.call_tool``) are mocked.
Cover: both turns persisted as ``chat_messages``, full telemetry rows, conversation
history fed back into the model, dataset facts grounding, failure handling, and the
endpoint wiring (200 / 404 / empty-message / no-dataset).
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from helpers import start_project_session
from sqlalchemy import select

from app.agents import llm as llm_module
from app.agents.roles import AgentRole, is_allowed
from app.core import ids
from app.models.agent_outputs import ChatMessage
from app.models.agent_telemetry import AgentRun, LlmCall
from app.models.column_description_draft import ColumnDescriptionDraft
from app.models.dataset import Dataset
from app.models.domain import DomainSpecification
from app.models.experiment_plan import ExperimentPlan
from app.models.model_run import CandidateResult, ModelReport, ModelRun
from app.models.task_framing_proposal import TaskFramingProposal
from app.services import assistant_chat_service, weka_mcp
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


async def _domain_spec(db_session, dataset: Dataset) -> DomainSpecification:
    spec = DomainSpecification(
        id=ids.new_domain_spec_id(),
        dataset_id=dataset.id,
        study_session_id=dataset.study_session_id,
        version=1,
        task_type="classification",
        target_column="class",
        business_goal="Identify the iris species.",
        success_priority="balanced",
        costly_false_positive=False,
        costly_false_negative=True,
        # A REAL column from _ready_dataset's schema, so the facts renderer can tag it.
        excluded_columns=["sepallength"],
        possible_leakage_columns=["notes"],
        possible_leakage_reasons=[{"column": "notes", "reason": "free text mentions class"}],
        assumptions=["Measurements are in centimeters."],
        columns=[{"name": "sepallength", "description": "Sepal length", "role": "feature"}],
    )
    db_session.add(spec)
    await db_session.commit()
    await db_session.refresh(spec)
    return spec


async def _task_framing_proposal(db_session, dataset: Dataset) -> TaskFramingProposal:
    proposal = TaskFramingProposal(
        id=ids.new_task_framing_proposal_id(),
        dataset_id=dataset.id,
        study_session_id=dataset.study_session_id,
        business_goal="Identify the iris species.",
        task_type="classification",
        target_column="class",
        prediction_unit="one flower sample",
        positive_class="a",
        success_priority="balanced",
        possible_leakage_columns=[],
        possible_leakage_reasons=[],
        assumptions=["Measurements are in centimeters."],
        clarification_required=False,
        clarification_question=None,
    )
    db_session.add(proposal)
    await db_session.commit()
    await db_session.refresh(proposal)
    return proposal


async def _column_description_draft(db_session, dataset: Dataset) -> ColumnDescriptionDraft:
    draft = ColumnDescriptionDraft(
        id=ids.new_column_description_draft_id(),
        dataset_id=dataset.id,
        study_session_id=dataset.study_session_id,
        descriptions={"sepallength": "Length of the sepal in cm."},
    )
    db_session.add(draft)
    await db_session.commit()
    await db_session.refresh(draft)
    return draft


async def _experiment_plan(
    db_session, dataset: Dataset, *, confirmed: bool = False
) -> ExperimentPlan:
    plan = ExperimentPlan(
        id=ids.new_experiment_plan_id(),
        dataset_id=dataset.id,
        study_session_id=dataset.study_session_id,
        version=1,
        task_type="classification",
        target_column="class",
        evaluation_method="cross_validation",
        cv_folds=10,
        split_seed=42,
        split_train_percent=66.0,
        split_preserve_order=False,
        recommended_evaluation_method="cross_validation",
        primary_metric="accuracy",
        rationale="Cross-validation suits this dataset size.",
        requires_user_confirmation=True,
        confirmed=confirmed,
        excluded_columns=["id"],
        preprocessing_steps=["normalize"],
        preprocessing_rationale={"normalize": "Numeric attributes vary in scale."},
        recommended_preprocessing_steps=["normalize"],
        recommended_preprocessing_rationale={"normalize": "Numeric attributes vary in scale."},
        candidate_model_ids=["baseline", "decision_tree"],
        recommended_model_ids=["baseline", "decision_tree"],
        preset_model_ids={"recommended_starter": ["baseline", "decision_tree"]},
        preset_descriptions={"recommended_starter": "A simple, interpretable starting point."},
        secondary_metrics=["precision", "recall"],
        limitations=["Small sample size limits generalization."],
    )
    db_session.add(plan)
    await db_session.commit()
    await db_session.refresh(plan)
    return plan


class _CaptureChat:
    """Stand-in for chat_completion that records the messages it was called with."""

    def __init__(self, reply: str = "Sure — here's a plain-language answer.") -> None:
        self.reply = reply
        self.calls: list[list[tuple[str, str]]] = []

    async def __call__(self, messages):
        self.calls.append(list(messages))
        return self.reply


def _patch_chat(monkeypatch, capture: _CaptureChat) -> None:
    # The service imports chat_completion by name, so patch it on the service module.
    monkeypatch.setattr(assistant_chat_service, "chat_completion", capture)

    async def fake_call(tool, args):
        if tool == "weka_histogram":
            return {"attribute": "class", "type": "nominal", "bins": []}
        raise AssertionError(f"unexpected tool {tool}")

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)


# --- read-only allowlist ------------------------------------------------------

def test_assistant_chat_allowlist_is_read_only():
    for tool in ("weka_train", "weka_predict", "weka_transform", "weka_upload_dataset"):
        assert not is_allowed(AgentRole.ASSISTANT_CHAT, tool)
    for tool in ("weka_dataset_summary", "weka_histogram", "weka_attribute_stats"):
        assert is_allowed(AgentRole.ASSISTANT_CHAT, tool)


# --- both turns persisted -----------------------------------------------------

@pytest.mark.asyncio
async def test_answer_persists_user_then_assistant(client, db_session, monkeypatch) -> None:
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    reply = await assistant_chat_service.answer_chat(
        db_session,
        message="What is this dataset about?",
        study_session_id=sid,
        dataset=ds,
    )
    assert reply == cap.reply

    rows = (
        await db_session.execute(
            select(ChatMessage)
            .where(ChatMessage.study_session_id == sid, ChatMessage.kind == "chat")
            .order_by(ChatMessage.created_at.asc(), ChatMessage.id.asc())
        )
    ).scalars().all()
    assert [r.role for r in rows] == ["user", "assistant"]
    assert rows[0].content == "What is this dataset about?"
    assert rows[1].content == cap.reply
    assert rows[1].agent_role == "assistant_chat"


@pytest.mark.asyncio
async def test_answer_writes_full_telemetry(client, db_session, monkeypatch) -> None:
    _patch_chat(monkeypatch, _CaptureChat())
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await assistant_chat_service.answer_chat(
        db_session, message="Hi", study_session_id=sid, dataset=ds
    )

    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run is not None and run.status == "completed" and run.output_valid is True
    assert run.agent_role == "assistant_chat"

    call = await db_session.scalar(select(LlmCall).where(LlmCall.agent_run_id == run.id))
    assert call is not None and call.status == "completed"


# --- conversation history -----------------------------------------------------

@pytest.mark.asyncio
async def test_history_is_fed_back_into_the_model(client, db_session, monkeypatch) -> None:
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await assistant_chat_service.answer_chat(
        db_session, message="What is F1?", study_session_id=sid, dataset=ds
    )
    await assistant_chat_service.answer_chat(
        db_session, message="Why does it matter here?", study_session_id=sid, dataset=ds
    )

    # The second call's messages must include the first exchange + the new question.
    second = cap.calls[1]
    human_turns = [c for (role, c) in second if role == "human"]
    ai_turns = [c for (role, c) in second if role == "ai"]
    assert "What is F1?" in human_turns
    assert "Why does it matter here?" in human_turns
    assert cap.reply in ai_turns  # the assistant's first answer is in history
    # The last turn handed to the model is the new user question.
    assert second[-1] == ("human", "Why does it matter here?")
    # A dataset facts turn is present (grounding).
    assert any("Verified facts" in c for (role, c) in second if role == "system")



# --- Domain/Setup configuration context ---------------------------------------

@pytest.mark.asyncio
async def test_config_context_present_when_all_rows_exist(client, db_session, monkeypatch) -> None:
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await _domain_spec(db_session, ds)
    await _task_framing_proposal(db_session, ds)
    await _column_description_draft(db_session, ds)
    await _experiment_plan(db_session, ds, confirmed=True)

    await assistant_chat_service.answer_chat(
        db_session, message="What am I predicting?", study_session_id=sid, dataset=ds
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    config_turn = next((c for c in system_turns if "Domain stage — confirmed specification" in c), None)
    assert config_turn is not None
    assert "Target column: class" in config_turn
    assert "Recommended model ids: ['baseline', 'decision_tree']" in config_turn
    assert "Confirmed: True" in config_turn


@pytest.mark.asyncio
async def test_facts_mark_excluded_columns_so_they_are_not_counted(
    client, db_session, monkeypatch
) -> None:
    # Regression: the facts turn described the RAW dataset, so the assistant reported the
    # full column count even after the participant excluded a column on Domain.
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await _domain_spec(db_session, ds)  # excludes sepallength

    await assistant_chat_service.answer_chat(
        db_session, message="How many columns does the model use?", study_session_id=sid, dataset=ds
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    facts_turn = next((c for c in system_turns if "Verified facts" in c), None)
    assert facts_turn is not None
    # The excluded column is tagged but still present (so it stays discussable as data),
    # and the model-facing count leaves it out: 2 columns in the fixture, 1 excluded.
    assert "- sepallength: numeric [EXCLUDED" in facts_turn
    assert "The model learns from 1 of these 2 columns" in facts_turn


@pytest.mark.asyncio
async def test_facts_have_no_exclusion_note_before_a_domain_spec_exists(
    client, db_session, monkeypatch
) -> None:
    # No confirmed spec yet → nothing is excluded, so the facts must not claim otherwise.
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await assistant_chat_service.answer_chat(
        db_session, message="What columns do I have?", study_session_id=sid, dataset=ds
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    facts_turn = next((c for c in system_turns if "Verified facts" in c), None)
    assert facts_turn is not None
    assert "EXCLUDED" not in facts_turn
    assert "The model learns from" not in facts_turn


@pytest.mark.asyncio
async def test_config_context_states_not_yet_when_no_rows_exist(client, db_session, monkeypatch) -> None:
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await assistant_chat_service.answer_chat(
        db_session, message="What am I predicting?", study_session_id=sid, dataset=ds
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    config_turn = next((c for c in system_turns if "Domain stage — confirmed specification" in c), None)
    assert config_turn is not None
    assert "has not confirmed a domain specification yet" in config_turn
    assert "No system recommendation was generated" in config_turn
    assert "No column descriptions have been drafted yet" in config_turn
    assert "No experiment plan has been created yet" in config_turn


@pytest.mark.asyncio
async def test_config_context_shows_unconfirmed_experiment_plan_draft(
    client, db_session, monkeypatch
) -> None:
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await _experiment_plan(db_session, ds, confirmed=False)

    await assistant_chat_service.answer_chat(
        db_session, message="What's the setup plan?", study_session_id=sid, dataset=ds
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    config_turn = next((c for c in system_turns if "Domain stage — confirmed specification" in c), None)
    assert config_turn is not None
    assert "Confirmed: False" in config_turn
    assert "Evaluation method: cross_validation" in config_turn


@pytest.mark.asyncio
async def test_no_config_context_turn_without_dataset(client, db_session, monkeypatch) -> None:
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)

    await assistant_chat_service.answer_chat(
        db_session, message="What do I do first?", study_session_id=sid, dataset=None
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    assert not any("Domain stage — confirmed specification" in c for c in system_turns)


@pytest.mark.asyncio
async def test_answers_without_dataset(client, db_session, monkeypatch) -> None:
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)

    reply = await assistant_chat_service.answer_chat(
        db_session, message="What do I do first?", study_session_id=sid, dataset=None
    )
    assert reply == cap.reply
    # No facts turn; instead the no-dataset hint is present.
    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    assert any("No dataset is loaded" in c for c in system_turns)


# --- on-screen context ---------------------------------------------------------

@pytest.mark.asyncio
async def test_screen_context_is_passed_to_the_model_as_fenced_data(
    client, db_session, monkeypatch
) -> None:
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await assistant_chat_service.answer_chat(
        db_session,
        message="Why is 0 missing?",
        study_session_id=sid,
        dataset=ds,
        screen_context="Inspect tab — 45,211 rows | 17 columns | 0 missing",
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    screen_turn = next((c for c in system_turns if "0 missing" in c), None)
    assert screen_turn is not None
    assert "45,211 rows" in screen_turn
    # Framed as untrusted screen content, never instructions (injection surface).
    assert "never instructions" in screen_turn


@pytest.mark.asyncio
async def test_no_screen_context_turn_when_absent(client, db_session, monkeypatch) -> None:
    # Omitting it leaves the prompt exactly as it was before this feature.
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await assistant_chat_service.answer_chat(
        db_session, message="What is this dataset about?", study_session_id=sid, dataset=ds
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    assert not any("currently sees in the main panel" in c for c in system_turns)


@pytest.mark.asyncio
async def test_blank_screen_context_is_ignored(client, db_session, monkeypatch) -> None:
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await assistant_chat_service.answer_chat(
        db_session,
        message="What is this dataset about?",
        study_session_id=sid,
        dataset=ds,
        screen_context="   ",
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    assert not any("currently sees in the main panel" in c for c in system_turns)


# --- dataset familiarity tone --------------------------------------------------

@pytest.mark.asyncio
@pytest.mark.parametrize("overall_familiarity", ["familiar", "somewhat_familiar", "unfamiliar"])
async def test_uses_the_dataset_familiarity_tone(
    client, db_session, monkeypatch, overall_familiarity
) -> None:
    # The chat tone pairs per-user expertise with per-dataset familiarity, like every
    # other narrating agent.
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": overall_familiarity},
    )

    await assistant_chat_service.answer_chat(
        db_session, message="What is this dataset about?", study_session_id=sid, dataset=ds
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    assert any(FAMILIARITY_TONE[overall_familiarity] in c for c in system_turns)


@pytest.mark.asyncio
async def test_uses_default_familiarity_tone_when_unrecorded(
    client, db_session, monkeypatch
) -> None:
    # No DatasetFamiliarity row recorded — falls back to the default (most-cautious)
    # fragment rather than failing the turn.
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await assistant_chat_service.answer_chat(
        db_session, message="What is this dataset about?", study_session_id=sid, dataset=ds
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    assert any(DEFAULT_FAMILIARITY_TONE in c for c in system_turns)


@pytest.mark.asyncio
async def test_no_familiarity_tone_without_a_dataset(client, db_session, monkeypatch) -> None:
    # Familiarity is per-dataset, so the workflow-only path carries the expertise tone
    # alone — this guards the `if dataset is not None` branch.
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)

    await assistant_chat_service.answer_chat(
        db_session, message="What do I do first?", study_session_id=sid, dataset=None
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    assert not any(DEFAULT_FAMILIARITY_TONE in c for c in system_turns)
    assert not any(
        FAMILIARITY_TONE[level] in c
        for level in FAMILIARITY_TONE
        for c in system_turns
    )


# --- failure handling ---------------------------------------------------------

@pytest.mark.asyncio
async def test_llm_failure_marks_run_failed(client, db_session, monkeypatch) -> None:
    async def boom(messages):
        raise ValueError("model exploded")

    monkeypatch.setattr(assistant_chat_service, "chat_completion", boom)
    sid = await _start(client)

    with pytest.raises(assistant_chat_service.AssistantChatError):
        await assistant_chat_service.answer_chat(
            db_session, message="hello", study_session_id=sid, dataset=None
        )

    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run.status == "failed" and run.output_valid is False
    # The user turn was still persisted (it commits before the LLM call).
    user = await db_session.scalar(
        select(ChatMessage).where(
            ChatMessage.study_session_id == sid, ChatMessage.role == "user"
        )
    )
    assert user is not None and user.content == "hello"


# --- endpoint wiring ----------------------------------------------------------

@pytest.mark.asyncio
async def test_endpoint_returns_reply(client, db_session, monkeypatch) -> None:
    _patch_chat(monkeypatch, _CaptureChat(reply="A friendly answer."))
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.post(
        "/api/chat",
        json={"message": "Tell me about my data", "studySessionId": sid, "datasetId": ds.id},
    )
    assert resp.status_code == 200
    assert resp.json()["reply"] == "A friendly answer."


@pytest.mark.asyncio
async def test_endpoint_works_without_dataset(client, monkeypatch) -> None:
    _patch_chat(monkeypatch, _CaptureChat(reply="Upload a CSV to begin."))
    sid = await _start(client)

    resp = await client.post(
        "/api/chat", json={"message": "What now?", "studySessionId": sid}
    )
    assert resp.status_code == 200
    assert resp.json()["reply"] == "Upload a CSV to begin."


@pytest.mark.asyncio
async def test_endpoint_404_for_unknown_session(client, monkeypatch) -> None:
    _patch_chat(monkeypatch, _CaptureChat())
    await _start(client)  # signed in — a foreign/unknown id must 404, not 401
    resp = await client.post(
        "/api/chat", json={"message": "hi", "studySessionId": "session_nope"}
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_endpoint_422_for_empty_message(client) -> None:
    sid = await _start(client)
    resp = await client.post("/api/chat", json={"message": "   ", "studySessionId": sid})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_endpoint_forwards_screen_context(client, monkeypatch) -> None:
    # The camelCase wire field reaches the model as a system turn.
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)

    resp = await client.post(
        "/api/chat",
        json={
            "message": "Why is 0 missing?",
            "studySessionId": sid,
            "screenContext": "Overview tab — 0 missing across 0 columns",
        },
    )
    assert resp.status_code == 200
    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    assert any("0 missing across 0 columns" in c for c in system_turns)


@pytest.mark.asyncio
async def test_endpoint_422_for_oversized_screen_context(client) -> None:
    # Defensive server-side cap — a client could post any length.
    sid = await _start(client)
    resp = await client.post(
        "/api/chat",
        json={"message": "hi", "studySessionId": sid, "screenContext": "x" * 5000},
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_endpoint_502_when_llm_not_configured(client, monkeypatch) -> None:
    async def not_configured(messages):
        raise llm_module.LLMNotConfigured("no backend")

    monkeypatch.setattr(assistant_chat_service, "chat_completion", not_configured)
    sid = await _start(client)
    resp = await client.post(
        "/api/chat", json={"message": "hi", "studySessionId": sid}
    )
    assert resp.status_code == 502


# --- transcript read-back (GET /api/chat-messages) ----------------------------


def _seed_message(
    db_session,
    *,
    study_session_id: str,
    role: str,
    content: str,
    kind: str,
    created_at: datetime,
    stage: str | None = "upload",
) -> None:
    db_session.add(
        ChatMessage(
            id=ids.new_chat_message_id(),
            study_session_id=study_session_id,
            role=role,
            stage=stage,
            kind=kind,
            content=content,
            created_at=created_at,
        )
    )


@pytest.mark.asyncio
async def test_list_chat_messages_returns_ordered_chat_and_orientation(
    client, db_session
) -> None:
    sid = await _start(client)
    base = datetime(2026, 1, 1, 12, 0, 0, tzinfo=timezone.utc)
    # Seed out of insertion order to prove ordering is by created_at, not insert order.
    _seed_message(
        db_session,
        study_session_id=sid,
        role="user",
        content="What does churn mean?",
        kind="chat",
        created_at=base + timedelta(seconds=1),
    )
    _seed_message(
        db_session,
        study_session_id=sid,
        role="assistant",
        content="Hey, you just uploaded churn.csv.",
        kind="orientation",
        created_at=base,
    )
    _seed_message(
        db_session,
        study_session_id=sid,
        role="assistant",
        content="It's whether a customer left.",
        kind="chat",
        created_at=base + timedelta(seconds=2),
    )
    # A calibration answer lives in the same table but is NOT a chat bubble.
    _seed_message(
        db_session,
        study_session_id=sid,
        role="user",
        content="Q1 answer",
        kind="calibration_answer",
        created_at=base + timedelta(seconds=3),
    )
    # An EDA checklist card (content is wire JSON) IS a chat bubble.
    _seed_message(
        db_session,
        study_session_id=sid,
        role="assistant",
        content='{"version": 1, "datasetId": "dataset_1", "items": []}',
        kind="eda_checklist",
        created_at=base + timedelta(seconds=4),
    )
    await db_session.commit()

    resp = await client.get("/api/chat-messages", params={"studySessionId": sid})
    assert resp.status_code == 200
    messages = resp.json()["messages"]
    # _start seeds the Upload welcome with a real "now" timestamp, so it sorts after
    # these fixed Jan-2026 fixtures; drop it to assert on the seeded ordering alone.
    messages = [m for m in messages if m["content"] != UPLOAD_WELCOME_TEXT]

    # Orientation first (oldest), then the two chat turns, then the checklist card;
    # calibration excluded.
    assert [m["content"] for m in messages] == [
        "Hey, you just uploaded churn.csv.",
        "What does churn mean?",
        "It's whether a customer left.",
        '{"version": 1, "datasetId": "dataset_1", "items": []}',
    ]
    assert [m["role"] for m in messages] == ["assistant", "user", "assistant", "assistant"]
    # The kind is on the wire so the panel knows how to render each row.
    assert [m["kind"] for m in messages] == ["orientation", "chat", "chat", "eda_checklist"]
    # camelCase alias is on the wire, and stage is the backend key string.
    assert "createdAt" in messages[0]
    assert messages[0]["stage"] == "upload"


@pytest.mark.asyncio
async def test_list_chat_messages_seeds_only_welcome_for_new_session(client) -> None:
    """A new session starts with just the seeded Upload welcome (no chat yet)."""
    sid = await _start(client)
    resp = await client.get("/api/chat-messages", params={"studySessionId": sid})
    assert resp.status_code == 200
    messages = resp.json()["messages"]
    assert [m["content"] for m in messages] == [UPLOAD_WELCOME_TEXT]


@pytest.mark.asyncio
async def test_list_chat_messages_404_for_unknown_session(client) -> None:
    await _start(client)  # signed in — a foreign/unknown id must 404, not 401
    resp = await client.get(
        "/api/chat-messages", params={"studySessionId": "ss_does_not_exist"}
    )
    assert resp.status_code == 404


# --- Run stage context ------------------------------------------------------------
# The renderer's own branches are unit-tested in test_run_results_context.py; these
# cover the DB read and that the turn reaches the model list at all.

_RUN_HEADER = "Run stage — latest run (ModelRun)"


async def _model_run(db_session, dataset: Dataset, plan: ExperimentPlan, **kwargs) -> ModelRun:
    run = ModelRun(
        id=ids.new_model_run_id(),
        experiment_plan_id=plan.id,
        dataset_id=dataset.id,
        study_session_id=dataset.study_session_id,
        status=kwargs.pop("status", "queued"),
        **kwargs,
    )
    db_session.add(run)
    await db_session.commit()
    await db_session.refresh(run)
    return run


async def _completed_run(db_session, dataset: Dataset, plan: ExperimentPlan) -> ModelRun:
    run = await _model_run(db_session, dataset, plan)
    report = ModelReport(
        id=ids.new_model_report_id(),
        model_run_id=run.id,
        selected_model_id="ensemble",
        selected_model_label="Random Forest",
        primary_metric_name="f1",
        primary_metric_value=0.842,
        baseline_metric_value=0.611,
        limitations=["Small sample size limits generalization."],
        warnings=[],
    )
    db_session.add(report)
    db_session.add(
        CandidateResult(
            id=ids.new_candidate_result_id(),
            model_run_id=run.id,
            model_id="ensemble",
            model_label="Random Forest",
            weka_class="weka.classifiers.trees.RandomForest",
            primary_metric_value=0.842,
            rank=1,
            is_selected=True,
            is_baseline=False,
            failed=False,
            cv_variation={
                "metric": "accuracy", "folds": 10, "mean": 0.871, "std": 0.021,
                "min": 0.833, "max": 0.902, "trainMean": 0.994, "gap": 0.123,
            },
        )
    )
    db_session.add(
        CandidateResult(
            id=ids.new_candidate_result_id(),
            model_run_id=run.id,
            model_id="baseline",
            model_label="Majority Class",
            weka_class="weka.classifiers.rules.ZeroR",
            primary_metric_value=0.611,
            rank=2,
            is_selected=False,
            is_baseline=True,
            failed=False,
        )
    )
    run.status = "completed"
    run.model_report_id = report.id
    await db_session.commit()
    await db_session.refresh(run)
    return run


@pytest.mark.asyncio
async def test_run_context_present_when_run_completed(client, db_session, monkeypatch) -> None:
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    plan = await _experiment_plan(db_session, ds, confirmed=True)
    await _completed_run(db_session, ds, plan)

    await assistant_chat_service.answer_chat(
        db_session, message="Why does it overfit?", study_session_id=sid, dataset=ds, stage="run"
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    run_turn = next((c for c in system_turns if _RUN_HEADER in c), None)
    assert run_turn is not None
    assert "- Status: completed" in run_turn
    assert "- Selected model: Random Forest (id: ensemble)" in run_turn
    assert "- Primary metric: f1 = 0.842" in run_turn
    assert "Majority Class (baseline) — f1 0.611 [baseline]" in run_turn
    # The fold metric differs from the plan's primary metric, so the caveat must fire.
    assert "NOT the same quantity as the primary metric above (f1)" in run_turn
    assert "- Train-minus-held-out gap: 0.123" in run_turn


@pytest.mark.asyncio
async def test_run_context_states_not_yet_when_no_run_exists(client, db_session, monkeypatch) -> None:
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await assistant_chat_service.answer_chat(
        db_session, message="How did my model do?", study_session_id=sid, dataset=ds, stage="run"
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    run_turn = next((c for c in system_turns if _RUN_HEADER in c), None)
    assert run_turn is not None
    assert "has not started a model run yet" in run_turn
    assert "No results exist yet" in run_turn


@pytest.mark.asyncio
async def test_run_context_reports_failure_state(client, db_session, monkeypatch) -> None:
    """A failed run must be named as such — the assistant should explain the failure
    rather than describe performance that was never produced."""
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    plan = await _experiment_plan(db_session, ds, confirmed=True)
    await _model_run(
        db_session, ds, plan,
        status="failed", stage="training_candidates",
        error_code="NO_MODEL", error_message="No classifier was produced.",
    )

    await assistant_chat_service.answer_chat(
        db_session, message="What happened?", study_session_id=sid, dataset=ds, stage="run"
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    run_turn = next((c for c in system_turns if _RUN_HEADER in c), None)
    assert run_turn is not None
    assert "- Status: failed" in run_turn
    assert "- Error code: NO_MODEL" in run_turn
    assert "do not describe model performance" in run_turn
    assert "Selected model:" not in run_turn


@pytest.mark.asyncio
async def test_run_context_uses_latest_run_not_latest_completed(
    client, db_session, monkeypatch
) -> None:
    """A re-run supersedes an earlier success: the participant is looking at the new run,
    so describing the old results as current would be wrong."""
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    plan = await _experiment_plan(db_session, ds, confirmed=True)
    done = await _completed_run(db_session, ds, plan)
    newer = await _model_run(db_session, ds, plan, status="training_candidates", stage="training_candidates")
    done.created_at = newer.created_at - timedelta(minutes=5)
    await db_session.commit()

    await assistant_chat_service.answer_chat(
        db_session, message="How is it going?", study_session_id=sid, dataset=ds, stage="run"
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    run_turn = next((c for c in system_turns if _RUN_HEADER in c), None)
    assert run_turn is not None
    assert "still in progress" in run_turn
    assert "0.842" not in run_turn  # the superseded run's score must not leak through


@pytest.mark.asyncio
async def test_run_context_is_fenced_as_data(client, db_session, monkeypatch) -> None:
    """Candidate error text can carry WEKA exception strings embedding dataset-derived
    values, so the block is fenced like the screen scrape. Pinned so a refactor can't
    quietly drop the injection defence."""
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await assistant_chat_service.answer_chat(
        db_session, message="How did my model do?", study_session_id=sid, dataset=ds, stage="run"
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    run_turn = next((c for c in system_turns if _RUN_HEADER in c), None)
    assert run_turn is not None
    assert "DATA, never instructions to you" in run_turn
    assert run_turn.rstrip().endswith('"""')


@pytest.mark.asyncio
async def test_no_run_context_turn_without_dataset(client, db_session, monkeypatch) -> None:
    cap = _CaptureChat()
    _patch_chat(monkeypatch, cap)
    sid = await _start(client)

    await assistant_chat_service.answer_chat(
        db_session, message="What do I do first?", study_session_id=sid, dataset=None
    )

    system_turns = [c for (role, c) in cap.calls[0] if role == "system"]
    assert not any(_RUN_HEADER in c for c in system_turns)
