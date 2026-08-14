"""Task Framing proposal cache: the agent's ORIGINAL recommendation, frozen.

The Task Framing agent *proposes* a `ProblemSpecification` (business goal, task
type, target, leakage columns/reasons, assumptions, clarification) for a dataset.
It deliberately does NOT propose columns to exclude from the model: which columns
the model learns from is the participant's decision, made in the Domain stage and
recorded on `DomainSpecification.excluded_columns`.
Historically this was purely ephemeral — recomputed via a fresh LLM call on every
Domain-stage visit — so every visit paid LLM latency and could in principle drift
between runs.

This table caches that ONE agent output per dataset, distinct from
`DomainSpecification` (what the user later confirmed/edited): the recommendation
never changes once computed, so — like `DatasetFamiliarity` — one row per
`dataset_id` is upserted in place rather than versioned. `task_framing_service`
writes here every time it actually runs the agent; the frontend reads here first
and only falls back to a fresh LLM call when no row exists yet.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class TaskFramingProposal(Base):
    __tablename__ = "task_framing_proposals"
    __table_args__ = (
        UniqueConstraint("dataset_id", name="uq_task_framing_proposals_dataset_id"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)  # taskframingprop_…
    dataset_id: Mapped[str] = mapped_column(ForeignKey("datasets.id"), index=True)
    study_session_id: Mapped[str] = mapped_column(
        ForeignKey("study_sessions.id"), index=True
    )
    business_goal: Mapped[str] = mapped_column(String)
    task_type: Mapped[str] = mapped_column(String)  # classification | regression
    target_column: Mapped[str | None] = mapped_column(String, nullable=True)
    prediction_unit: Mapped[str] = mapped_column(String)
    positive_class: Mapped[str | None] = mapped_column(String, nullable=True)
    success_priority: Mapped[str] = mapped_column(String)
    possible_leakage_columns: Mapped[list] = mapped_column(JSONB)
    # [{column, reason}] — one entry per possible_leakage_columns entry.
    possible_leakage_reasons: Mapped[list] = mapped_column(JSONB)
    assumptions: Mapped[list] = mapped_column(JSONB)
    clarification_required: Mapped[bool] = mapped_column(Boolean)
    clarification_question: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
