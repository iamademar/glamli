"""Agent / LLM / tool telemetry tables (master §11, §12; plan 04 §6).

Three append-only tables capture every LLM and MCP interaction so that — per the
study's traceability requirement (master §21.19) — each agent run, each model
call, and each tool call is reconstructable after the fact.

- ``agent_runs``  — one row per role-agent invocation (a node firing).
- ``llm_calls``   — one row per LLM round-trip within a run.
- ``tool_calls``  — one row per WEKA MCP tool call (including *rejected* ones).

Every row carries the master §10.4 correlation metadata (study_session_id,
condition_run_id, task_attempt_id, agent_role, …) so the admin timeline can stitch
the agent's reasoning, its model calls, and its tool calls together.

Privacy (master §11, §16): these are research telemetry, not operational logs.
Prompt/response text is NOT stored here — only structural metadata, status,
latency, token counts, and error codes. Raw transcripts live in ``chat_messages``
(the consented research store, added by its slice), never duplicated into logs.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, Integer, String, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class AgentRun(Base):
    """One invocation of a role-specialised agent (master §5, §11 agent.* events)."""

    __tablename__ = "agent_runs"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # agentrun_…
    request_id: Mapped[str] = mapped_column(String, index=True)
    # Correlation metadata (master §10.4). Nullable: some early-stage runs (e.g.
    # calibration before a condition run exists) won't have every id.
    participant_code: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    study_session_id: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    condition_run_id: Mapped[str | None] = mapped_column(String, nullable=True)
    task_attempt_id: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    model_run_id: Mapped[str | None] = mapped_column(String, nullable=True)

    agent_role: Mapped[str] = mapped_column(String, index=True)  # roles.AgentRole value
    stage: Mapped[str | None] = mapped_column(String, nullable=True)
    status: Mapped[str] = mapped_column(String, default="started")  # started|completed|failed
    prompt_version: Mapped[str | None] = mapped_column(String, nullable=True)
    # Whether the structured output validated against its contract schema.
    output_valid: Mapped[bool | None] = mapped_column(nullable=True)
    error_code: Mapped[str | None] = mapped_column(String, nullable=True)

    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class LlmCall(Base):
    """One LLM round-trip (master §11 llm.* events)."""

    __tablename__ = "llm_calls"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # llmcall_…
    agent_run_id: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    request_id: Mapped[str] = mapped_column(String, index=True)
    study_session_id: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    task_attempt_id: Mapped[str | None] = mapped_column(String, nullable=True)
    agent_role: Mapped[str | None] = mapped_column(String, nullable=True)

    model_version: Mapped[str] = mapped_column(String)  # llm.llm_model_version()
    status: Mapped[str] = mapped_column(String, default="started")  # started|completed|failed
    structured_output_valid: Mapped[bool | None] = mapped_column(nullable=True)
    prompt_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    completion_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    latency_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String, nullable=True)

    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class ToolCall(Base):
    """One WEKA MCP tool call, including rejected ones (master §11 mcp.* events).

    A ``rejected`` row records an allowlist violation (``mcp.tool_rejected``) — the
    tool did not run. ``arguments`` are stored as JSONB for auditability; they are
    server-controlled tool args (algorithm ids, dataset handles), never raw dataset
    rows or participant text (master §11)."""

    __tablename__ = "tool_calls"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # toolcall_…
    agent_run_id: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    request_id: Mapped[str] = mapped_column(String, index=True)
    study_session_id: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    task_attempt_id: Mapped[str | None] = mapped_column(String, nullable=True)
    agent_role: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    model_run_id: Mapped[str | None] = mapped_column(String, nullable=True)

    tool_name: Mapped[str] = mapped_column(String, index=True)
    status: Mapped[str] = mapped_column(String)  # started|succeeded|failed|rejected
    arguments: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    latency_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String, nullable=True)

    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
