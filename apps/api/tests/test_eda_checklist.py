"""EDA Checklist service tests (master §5.3).

The LLM (``structured_model``) and the WEKA MCP (``weka_mcp.call_tool``) are mocked.
Cover: read-only allowlist enforcement, the card persisted as one ``chat_messages``
row whose content is parseable wire JSON, deterministic counts that the LLM cannot
contradict, hallucinated-target validation, the attention flag, full telemetry, the
deterministic fallback on LLM failure, and endpoint wiring.
"""

from __future__ import annotations

import json

import pytest
from glamli_contracts import EdaChecklistFacts
from helpers import start_project_session
from sqlalchemy import select

from app.agents.roles import AgentRole, is_allowed
from app.core import ids
from app.models.agent_outputs import ChatMessage
from app.models.agent_telemetry import AgentRun, LlmCall, ToolCall
from app.models.dataset import Dataset
from app.services import eda_checklist_service, weka_mcp
from app.services.dataset_familiarity_service import DEFAULT_FAMILIARITY_TONE, FAMILIARITY_TONE


async def _start(client) -> str:
    return await start_project_session(client)


async def _ready_dataset(
    db_session, study_session_id: str, *, summary: list | None = None
) -> Dataset:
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
        summary=summary
        if summary is not None
        else [{"name": "sepallength", "type": "numeric", "missing": 0, "numeric": {"min": 4.3}}],
        preview=[[5.1, "a"], [4.9, "b"]],
    )
    db_session.add(ds)
    await db_session.commit()
    await db_session.refresh(ds)
    return ds


_FACTS = EdaChecklistFacts(
    row_meaning="Each row appears to be one flower.",
    likely_target="class",
    special_values=["`sepallength` uses -1, which likely means the length was not measured."],
    fields_needing_interpretation=[],
)

_CLEAN_FACTS = EdaChecklistFacts(
    row_meaning="Each row appears to be one flower.",
    likely_target="class",
    special_values=[],
    fields_needing_interpretation=[],
)


class _FakeStructured:
    def __init__(self, facts):
        self._facts = facts
        self.messages = None

    async def ainvoke(self, messages):
        self.messages = messages
        return self._facts


def _patch(monkeypatch, facts=_FACTS, *, histogram=None) -> _FakeStructured:
    fake = _FakeStructured(facts)
    monkeypatch.setattr(
        eda_checklist_service,
        "structured_model",
        lambda schema: fake,
    )

    async def fake_call(tool, args):
        if tool == "weka_histogram":
            return histogram or {"attribute": "class", "type": "nominal", "bins": []}
        raise AssertionError(f"unexpected tool {tool}")

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)
    return fake


def _items_by_key(checklist) -> dict:
    return {item.key: item for item in checklist.items}


# --- read-only allowlist ------------------------------------------------------

def test_eda_checklist_allowlist_is_read_only():
    # No training/prediction/modification tool is reachable by the checklist agent.
    for tool in ("weka_train", "weka_predict", "weka_transform", "weka_upload_dataset"):
        assert not is_allowed(AgentRole.EDA_CHECKLIST, tool)
    # The EDA reads it needs are allowed.
    for tool in ("weka_dataset_summary", "weka_histogram", "weka_attribute_stats"):
        assert is_allowed(AgentRole.EDA_CHECKLIST, tool)


# --- composition: deterministic facts win -------------------------------------

@pytest.mark.asyncio
async def test_counts_come_from_the_dataset_row(client, db_session, monkeypatch) -> None:
    # Whatever the LLM says, the record/field counts on the card are the Dataset
    # row's real numbers.
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    _, checklist = await eda_checklist_service.build_checklist(
        db_session, dataset=ds, study_session_id=sid
    )
    items = _items_by_key(checklist)
    assert items["contents"].facts[0] == "You can answer by checking whether:"
    assert items["contents"].facts[1] == "there are 150 rows and 2 columns"
    assert "Each row appears to be one flower." in items["contents"].facts
    assert checklist.dataset_id == ds.id
    assert checklist.file_name == "iris.arff"
    assert [i.key for i in checklist.items] == ["contents", "trust", "fields", "relationships"]
    assert [i.link for i in checklist.items] == [
        "overview",
        "preview",
        "visualization",
        "technical",
    ]


@pytest.mark.asyncio
async def test_hallucinated_target_falls_back_to_class_attribute(
    client, db_session, monkeypatch
) -> None:
    bad = _FACTS.model_copy(update={"likely_target": "not_a_real_column"})
    _patch(monkeypatch, facts=bad)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    _, checklist = await eda_checklist_service.build_checklist(
        db_session, dataset=ds, study_session_id=sid
    )
    items = _items_by_key(checklist)
    assert "the target column is `class`" in items["contents"].facts
    assert not any("not_a_real_column" in f for f in items["contents"].facts)


# --- the attention flag --------------------------------------------------------

@pytest.mark.asyncio
async def test_trust_attention_set_by_missing_values(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch, facts=_CLEAN_FACTS)
    sid = await _start(client)
    ds = await _ready_dataset(
        db_session,
        sid,
        summary=[
            {"name": "sepallength", "type": "numeric", "missing": 7},
            {"name": "class", "type": "nominal", "missing": 0},
        ],
    )

    _, checklist = await eda_checklist_service.build_checklist(
        db_session, dataset=ds, study_session_id=sid
    )
    trust = _items_by_key(checklist)["trust"]
    assert trust.attention is True
    assert trust.facts[0] == "You can answer by checking whether:"
    assert trust.facts[1] == "the 7 missing values in `sepallength` are expected"


@pytest.mark.asyncio
async def test_trust_attention_set_by_special_values_alone(
    client, db_session, monkeypatch
) -> None:
    # No missing values, but the LLM flagged a sentinel → still "!".
    _patch(monkeypatch, facts=_FACTS)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    _, checklist = await eda_checklist_service.build_checklist(
        db_session, dataset=ds, study_session_id=sid
    )
    trust = _items_by_key(checklist)["trust"]
    assert trust.attention is True
    assert trust.facts[0] == "You can answer by checking whether:"
    assert trust.facts[1] == "there are no missing values"
    assert any("uses -1" in f for f in trust.facts)


@pytest.mark.asyncio
async def test_trust_clean_dataset_has_no_attention(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch, facts=_CLEAN_FACTS)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    _, checklist = await eda_checklist_service.build_checklist(
        db_session, dataset=ds, study_session_id=sid
    )
    trust = _items_by_key(checklist)["trust"]
    assert trust.attention is False
    assert trust.facts == [
        "You can answer by checking whether:",
        "there are no missing values",
    ]


# --- persistence ----------------------------------------------------------------

@pytest.mark.asyncio
async def test_persists_one_chat_message_with_wire_json(
    client, db_session, monkeypatch
) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    message, checklist = await eda_checklist_service.build_checklist(
        db_session, dataset=ds, study_session_id=sid
    )

    rows = (
        await db_session.execute(
            select(ChatMessage).where(
                ChatMessage.study_session_id == sid, ChatMessage.kind == "eda_checklist"
            )
        )
    ).scalars().all()
    assert len(rows) == 1
    row = rows[0]
    assert row.id == message.id
    assert row.role == "assistant"
    assert row.agent_role == "eda_checklist"
    # The content is the camelCase wire JSON — the same shape the endpoint returns,
    # so the frontend rehydrates it with the same parser.
    payload = json.loads(row.content)
    assert payload["version"] == 1
    assert payload["datasetId"] == ds.id
    assert payload["fileName"] == "iris.arff"
    assert [i["key"] for i in payload["items"]] == [
        "contents",
        "trust",
        "fields",
        "relationships",
    ]
    assert payload["items"][0]["facts"][0] == "You can answer by checking whether:"
    assert payload["items"][0]["facts"][1] == "there are 150 rows and 2 columns"


@pytest.mark.asyncio
async def test_writes_full_telemetry(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await eda_checklist_service.build_checklist(
        db_session, dataset=ds, study_session_id=sid
    )

    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run is not None and run.status == "completed" and run.output_valid is True
    assert run.agent_role == "eda_checklist"

    llm = await db_session.scalar(select(LlmCall).where(LlmCall.agent_run_id == run.id))
    assert llm is not None and llm.status == "completed"

    # The class histogram pre-fetch was logged as a succeeded tool call.
    tool = await db_session.scalar(
        select(ToolCall).where(
            ToolCall.agent_run_id == run.id, ToolCall.tool_name == "weka_histogram"
        )
    )
    assert tool is not None and tool.status == "succeeded"


# --- LLM failure → deterministic fallback ---------------------------------------

@pytest.mark.asyncio
async def test_llm_failure_falls_back_to_deterministic_card(
    client, db_session, monkeypatch
) -> None:
    class _Boom:
        async def ainvoke(self, _messages):
            raise ValueError("schema mismatch")

    monkeypatch.setattr(eda_checklist_service, "structured_model", lambda schema: _Boom())

    async def fake_call(tool, args):
        return {"attribute": "class", "type": "nominal", "bins": []}

    monkeypatch.setattr(weka_mcp, "call_tool", fake_call)

    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    # No raise — the checklist is core UX, so it degrades instead of disappearing.
    message, checklist = await eda_checklist_service.build_checklist(
        db_session, dataset=ds, study_session_id=sid
    )
    items = _items_by_key(checklist)
    # Deterministic facts survive; LLM-only lines are simply absent.
    assert items["contents"].facts[0] == "You can answer by checking whether:"
    assert items["contents"].facts[1] == "there are 150 rows and 2 columns"
    # The detected class attribute still names the likely target without the LLM.
    assert "the target column is `class`" in items["contents"].facts
    assert items["trust"].facts == [
        "You can answer by checking whether:",
        "there are no missing values",
    ]

    # The failed run is still recorded, and the card is still persisted.
    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run.status == "failed" and run.output_valid is False
    row = await db_session.scalar(
        select(ChatMessage).where(
            ChatMessage.study_session_id == sid, ChatMessage.kind == "eda_checklist"
        )
    )
    assert row is not None and row.id == message.id


# --- endpoint wiring ----------------------------------------------------------

@pytest.mark.asyncio
async def test_endpoint_returns_message_id_and_checklist(
    client, db_session, monkeypatch
) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    resp = await client.post(
        "/api/eda-checklists",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["messageId"].startswith("msg_")
    assert body["createdAt"]
    checklist = body["checklist"]
    assert checklist["datasetId"] == ds.id
    assert checklist["fileName"] == "iris.arff"
    assert [i["key"] for i in checklist["items"]] == [
        "contents",
        "trust",
        "fields",
        "relationships",
    ]
    # The response body and the persisted content are the same wire shape.
    row = await db_session.scalar(
        select(ChatMessage).where(ChatMessage.id == body["messageId"])
    )
    assert json.loads(row.content) == checklist


@pytest.mark.asyncio
async def test_endpoint_404_for_unknown_dataset(client) -> None:
    sid = await _start(client)
    resp = await client.post(
        "/api/eda-checklists", json={"datasetId": "dataset_nope", "studySessionId": sid}
    )
    assert resp.status_code == 404


# --- dataset familiarity tone -----------------------------------------------

@pytest.mark.asyncio
async def test_defaults_to_unfamiliar_tone_when_never_answered(
    client, db_session, monkeypatch
) -> None:
    fake = _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await eda_checklist_service.build_checklist(db_session, dataset=ds, study_session_id=sid)

    assert DEFAULT_FAMILIARITY_TONE in fake.messages[1][1]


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

    await eda_checklist_service.build_checklist(db_session, dataset=ds, study_session_id=sid)

    assert FAMILIARITY_TONE[overall_familiarity] in fake.messages[1][1]
