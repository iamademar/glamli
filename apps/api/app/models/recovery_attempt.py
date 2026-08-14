"""Recovery-attempt table: the audit of Recovery & Diagnosis agent decisions
(master §5.7, §12, plan 10).

When a known failure occurs during a run (registration, transform, training,
evaluation, prediction, MCP, or WEKA validation), the worker asks the Recovery
agent for a single ``RecoveryDecision`` and records it here — one row per attempt.
The agent chooses the action; the *worker* enforces the hard limits (master §5.7):
at most 1 automatic retry per operation and 2 total recovery attempts per model
run. ``attempt_number`` and ``operation`` are what the worker counts against those
limits; ``succeeded`` is null while pending, then set once the retry resolves.

``error_code`` is the machine-readable code from the enriched MCP error shape
(master §10.5) or the executor's ``ExecutorError.code`` — the signal the agent
branched on. Nothing here is arbitrary: ``recovery_action`` is one of the approved
values in ``glamli_contracts.RecoveryDecision``.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class RecoveryAttempt(Base):
    __tablename__ = "recovery_attempts"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # rec_…
    model_run_id: Mapped[str] = mapped_column(ForeignKey("model_runs.id"), index=True)

    # Which operation failed (e.g. "training", "evaluation", "prediction") and the
    # machine-readable error code the agent branched on.
    operation: Mapped[str] = mapped_column(String)
    error_code: Mapped[str] = mapped_column(String)

    # 1-based attempt counter for this operation; the worker enforces ≤1 per op and
    # ≤2 per run against these rows.
    attempt_number: Mapped[int] = mapped_column(Integer)

    # The agent's chosen recovery_action (one of the approved RecoveryDecision values)
    # and its participant-facing message.
    recovery_action: Mapped[str] = mapped_column(String)
    requires_confirmation: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False
    )
    user_message: Mapped[str] = mapped_column(String)

    # Null while the retry is pending; True/False once it resolves.
    succeeded: Mapped[bool | None] = mapped_column(Boolean, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
