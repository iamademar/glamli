"""Agent telemetry recorder tests (master §10.4, §11; plan 04 §6).

DB-backed (uses the shared db_session fixture). Verify agent_runs / llm_calls /
tool_calls rows are written with correlation metadata, and that a rejected tool
call is recorded as status=rejected (the tool did not run).
"""

from __future__ import annotations

from sqlalchemy import select

from app.agents.telemetry import AgentTelemetry, CorrelationContext
from app.models.agent_telemetry import AgentRun, LlmCall, ToolCall


def _ctx() -> CorrelationContext:
    return CorrelationContext(
        participant_code="P001",
        study_session_id="session_abc",
        task_attempt_id="task_xyz",
        agent_role="eda_checklist",
        stage="explore",
    )


async def test_agent_run_lifecycle_is_recorded(db_session):
    ctx = _ctx()
    rec = AgentTelemetry(db_session, ctx)

    run_id = await rec.start_agent_run(prompt_version="v1")
    await rec.finish_agent_run(run_id, status="completed", output_valid=True)

    row = (await db_session.execute(select(AgentRun).where(AgentRun.id == run_id))).scalar_one()
    assert row.status == "completed"
    assert row.output_valid is True
    assert row.agent_role == "eda_checklist"
    assert row.study_session_id == "session_abc"  # correlation metadata stamped
    assert row.request_id == ctx.request_id
    assert row.completed_at is not None


async def test_llm_call_recorded_with_correlation(db_session):
    ctx = _ctx()
    rec = AgentTelemetry(db_session, ctx)
    run_id = await rec.start_agent_run()

    call_id = await rec.record_llm_call(
        agent_run_id=run_id,
        model_version="local:test-model",
        status="completed",
        structured_output_valid=True,
        latency_ms=123,
    )

    row = (await db_session.execute(select(LlmCall).where(LlmCall.id == call_id))).scalar_one()
    assert row.agent_run_id == run_id
    assert row.model_version == "local:test-model"
    assert row.structured_output_valid is True
    assert row.study_session_id == "session_abc"


async def test_successful_tool_call_recorded(db_session):
    rec = AgentTelemetry(db_session, _ctx())
    run_id = await rec.start_agent_run()
    call_id = await rec.record_tool_call(
        agent_run_id=run_id,
        tool_name="weka_histogram",
        status="succeeded",
        arguments={"attribute": "age"},
        latency_ms=42,
    )
    row = (await db_session.execute(select(ToolCall).where(ToolCall.id == call_id))).scalar_one()
    assert row.tool_name == "weka_histogram"
    assert row.status == "succeeded"
    assert row.arguments == {"attribute": "age"}


async def test_rejected_tool_call_recorded_and_not_run(db_session):
    # The mcp.tool_rejected path: a tool the role can't use is logged as rejected.
    rec = AgentTelemetry(db_session, _ctx())
    run_id = await rec.start_agent_run()
    call_id = await rec.record_tool_rejected(
        agent_run_id=run_id, tool_name="weka_train", reason="not in eda_checklist allowlist"
    )
    row = (await db_session.execute(select(ToolCall).where(ToolCall.id == call_id))).scalar_one()
    assert row.status == "rejected"
    assert row.tool_name == "weka_train"
    assert row.error_code == "not in eda_checklist allowlist"
