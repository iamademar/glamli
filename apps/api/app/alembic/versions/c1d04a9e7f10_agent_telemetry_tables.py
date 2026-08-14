"""agent_runs, llm_calls, tool_calls (plan 04 §6, master §12)

Revision ID: c1d04a9e7f10
Revises: af803d036155
Create Date: 2026-06-26
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "c1d04a9e7f10"
down_revision: str | None = "af803d036155"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "agent_runs",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("request_id", sa.String(), nullable=False),
        sa.Column("participant_code", sa.String(), nullable=True),
        sa.Column("study_session_id", sa.String(), nullable=True),
        sa.Column("condition_run_id", sa.String(), nullable=True),
        sa.Column("task_attempt_id", sa.String(), nullable=True),
        sa.Column("model_run_id", sa.String(), nullable=True),
        sa.Column("agent_role", sa.String(), nullable=False),
        sa.Column("stage", sa.String(), nullable=True),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("prompt_version", sa.String(), nullable=True),
        sa.Column("output_valid", sa.Boolean(), nullable=True),
        sa.Column("error_code", sa.String(), nullable=True),
        sa.Column(
            "started_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_runs")),
    )
    op.create_index(op.f("ix_agent_runs_request_id"), "agent_runs", ["request_id"])
    op.create_index(
        op.f("ix_agent_runs_participant_code"), "agent_runs", ["participant_code"]
    )
    op.create_index(
        op.f("ix_agent_runs_study_session_id"), "agent_runs", ["study_session_id"]
    )
    op.create_index(
        op.f("ix_agent_runs_task_attempt_id"), "agent_runs", ["task_attempt_id"]
    )
    op.create_index(op.f("ix_agent_runs_agent_role"), "agent_runs", ["agent_role"])

    op.create_table(
        "llm_calls",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("agent_run_id", sa.String(), nullable=True),
        sa.Column("request_id", sa.String(), nullable=False),
        sa.Column("study_session_id", sa.String(), nullable=True),
        sa.Column("task_attempt_id", sa.String(), nullable=True),
        sa.Column("agent_role", sa.String(), nullable=True),
        sa.Column("model_version", sa.String(), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("structured_output_valid", sa.Boolean(), nullable=True),
        sa.Column("prompt_tokens", sa.Integer(), nullable=True),
        sa.Column("completion_tokens", sa.Integer(), nullable=True),
        sa.Column("latency_ms", sa.Integer(), nullable=True),
        sa.Column("error_code", sa.String(), nullable=True),
        sa.Column(
            "started_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_llm_calls")),
    )
    op.create_index(op.f("ix_llm_calls_agent_run_id"), "llm_calls", ["agent_run_id"])
    op.create_index(op.f("ix_llm_calls_request_id"), "llm_calls", ["request_id"])
    op.create_index(
        op.f("ix_llm_calls_study_session_id"), "llm_calls", ["study_session_id"]
    )

    op.create_table(
        "tool_calls",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("agent_run_id", sa.String(), nullable=True),
        sa.Column("request_id", sa.String(), nullable=False),
        sa.Column("study_session_id", sa.String(), nullable=True),
        sa.Column("task_attempt_id", sa.String(), nullable=True),
        sa.Column("agent_role", sa.String(), nullable=True),
        sa.Column("model_run_id", sa.String(), nullable=True),
        sa.Column("tool_name", sa.String(), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("arguments", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("latency_ms", sa.Integer(), nullable=True),
        sa.Column("error_code", sa.String(), nullable=True),
        sa.Column(
            "started_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_tool_calls")),
    )
    op.create_index(op.f("ix_tool_calls_agent_run_id"), "tool_calls", ["agent_run_id"])
    op.create_index(op.f("ix_tool_calls_request_id"), "tool_calls", ["request_id"])
    op.create_index(
        op.f("ix_tool_calls_study_session_id"), "tool_calls", ["study_session_id"]
    )
    op.create_index(op.f("ix_tool_calls_agent_role"), "tool_calls", ["agent_role"])
    op.create_index(op.f("ix_tool_calls_tool_name"), "tool_calls", ["tool_name"])


def downgrade() -> None:
    op.drop_table("tool_calls")
    op.drop_table("llm_calls")
    op.drop_table("agent_runs")
