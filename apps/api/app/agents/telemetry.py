"""Agent-run telemetry recorder (plan 04 §6, master §10.4, §11).

Persists ``agent_runs`` / ``llm_calls`` / ``tool_calls`` rows and tags each with
the master §10.4 correlation metadata, so the admin timeline can stitch an agent's
reasoning to its model calls and tool calls. The recorder is a thin, explicit
layer (not a LangChain callback subclass) because the study needs deterministic,
inspectable rows — and because tool *rejection* (``mcp.tool_rejected``) happens in
our guard wrapper, not inside LangChain.

Each method commits its own row so telemetry survives even if the surrounding
agent call later fails; research telemetry must be durable independent of the
operation's outcome (master §11). Event payloads never include prompt/response
text or dataset rows (master §11, §16) — only structural metadata.

The event *names* come from ``packages/study-events`` (``llm.call_started`` …); a
typo can't invent an event name. (UiEvent rows for the participant-facing timeline
are written by the existing telemetry endpoint; this recorder writes the
agent-internal tables. A later slice can also bridge these to ``ui_events`` where
the admin timeline needs them.)
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field

# Import-time assertion that the names we emit really exist in the canonical set,
# so a rename in events.json surfaces here immediately rather than at runtime.
from glamli_study_events import is_event_name as _is_event_name
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import ids
from app.core.time import utc_now
from app.models.agent_telemetry import AgentRun, LlmCall, ToolCall

for _name in (
    "agent.started",
    "agent.completed",
    "agent.failed",
    "llm.call_started",
    "llm.call_completed",
    "llm.call_failed",
    "mcp.tool_started",
    "mcp.tool_succeeded",
    "mcp.tool_failed",
    "mcp.tool_rejected",
):
    assert _is_event_name(_name), f"unknown telemetry event {_name!r}"
del _name


@dataclass(frozen=True)
class CorrelationContext:
    """The master §10.4 correlation metadata threaded through an agent invocation.

    A fresh ``request_id`` is minted per top-level request unless one is supplied;
    everything else is optional because early-stage runs (e.g. calibration before a
    condition run exists) lack some ids.
    """

    request_id: str = field(default_factory=ids.new_request_id)
    participant_code: str | None = None
    study_session_id: str | None = None
    condition_run_id: str | None = None
    task_attempt_id: str | None = None
    model_run_id: str | None = None
    agent_role: str | None = None
    stage: str | None = None


class AgentTelemetry:
    """Records agent/LLM/tool rows for one correlation context.

    Construct per request with the context; pass the same DB session the request
    uses. Methods return the row id so callers can chain (e.g. an llm_call links to
    its agent_run).
    """

    def __init__(self, session: AsyncSession, ctx: CorrelationContext):
        self._session = session
        self.ctx = ctx

    # --- agent_runs (agent.* events) ---------------------------------------

    async def start_agent_run(self, *, prompt_version: str | None = None) -> str:
        """Open an ``agent_runs`` row (status=started); returns its id."""
        run_id = ids.new_agent_run_id()
        row = AgentRun(
            id=run_id,
            request_id=self.ctx.request_id,
            participant_code=self.ctx.participant_code,
            study_session_id=self.ctx.study_session_id,
            condition_run_id=self.ctx.condition_run_id,
            task_attempt_id=self.ctx.task_attempt_id,
            model_run_id=self.ctx.model_run_id,
            agent_role=self.ctx.agent_role or "unknown",
            stage=self.ctx.stage,
            status="started",
            prompt_version=prompt_version,
        )
        self._session.add(row)
        await self._session.commit()
        return run_id

    async def finish_agent_run(
        self,
        agent_run_id: str,
        *,
        status: str,
        output_valid: bool | None = None,
        error_code: str | None = None,
    ) -> None:
        """Close an ``agent_runs`` row (status=completed|failed)."""
        row = await self._session.get(AgentRun, agent_run_id)
        if row is None:  # pragma: no cover - defensive
            return
        row.status = status
        row.output_valid = output_valid
        row.error_code = error_code
        row.completed_at = utc_now()
        await self._session.commit()

    # --- llm_calls (llm.* events) ------------------------------------------

    async def record_llm_call(
        self,
        *,
        agent_run_id: str | None,
        model_version: str,
        status: str,
        structured_output_valid: bool | None = None,
        prompt_tokens: int | None = None,
        completion_tokens: int | None = None,
        latency_ms: int | None = None,
        error_code: str | None = None,
    ) -> str:
        """Persist one completed/failed ``llm_calls`` row; returns its id."""
        call_id = ids.new_llm_call_id()
        row = LlmCall(
            id=call_id,
            agent_run_id=agent_run_id,
            request_id=self.ctx.request_id,
            study_session_id=self.ctx.study_session_id,
            task_attempt_id=self.ctx.task_attempt_id,
            agent_role=self.ctx.agent_role,
            model_version=model_version,
            status=status,
            structured_output_valid=structured_output_valid,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            latency_ms=latency_ms,
            error_code=error_code,
            completed_at=utc_now() if status != "started" else None,
        )
        self._session.add(row)
        await self._session.commit()
        return call_id

    # --- tool_calls (mcp.* events) -----------------------------------------

    async def record_tool_call(
        self,
        *,
        agent_run_id: str | None,
        tool_name: str,
        status: str,
        arguments: dict | None = None,
        latency_ms: int | None = None,
        error_code: str | None = None,
    ) -> str:
        """Persist one ``tool_calls`` row.

        ``status`` is one of started|succeeded|failed|rejected. A ``rejected`` row
        records an allowlist violation (the tool did not run) — log it via
        :meth:`record_tool_rejected` for the conventional shape.
        """
        call_id = ids.new_tool_call_id()
        row = ToolCall(
            id=call_id,
            agent_run_id=agent_run_id,
            request_id=self.ctx.request_id,
            study_session_id=self.ctx.study_session_id,
            task_attempt_id=self.ctx.task_attempt_id,
            agent_role=self.ctx.agent_role,
            model_run_id=self.ctx.model_run_id,
            tool_name=tool_name,
            status=status,
            arguments=arguments,
            latency_ms=latency_ms,
            error_code=error_code,
            completed_at=utc_now() if status != "started" else None,
        )
        self._session.add(row)
        await self._session.commit()
        return call_id

    async def record_tool_rejected(
        self, *, agent_run_id: str | None, tool_name: str, reason: str
    ) -> str:
        """Record an allowlist rejection (``mcp.tool_rejected``); the tool did not run."""
        return await self.record_tool_call(
            agent_run_id=agent_run_id,
            tool_name=tool_name,
            status="rejected",
            error_code=reason,
        )


def now_ms() -> float:
    """Monotonic millisecond clock for latency measurement (not wall time)."""
    return time.monotonic() * 1000.0
