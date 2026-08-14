"""Column description draft cache: the LLM's last drafted per-column notes.

The column-descriptions agent drafts one plain-language note per dataset column
(see app/services/column_descriptions_service.py) to pre-fill the Domain stage's
column cards. Historically this was purely ephemeral — recomputed via a fresh LLM
call on every Domain-stage visit — so every visit paid LLM latency.

This table caches that ONE agent output per dataset, distinct from the
user-confirmed notes stored in `domain_specifications`: the draft never changes
once computed, so — like `DatasetFamiliarity` and `TaskFramingProposal` — one row
per `dataset_id` is upserted in place rather than versioned. The service writes
here every time it actually runs the agent; the frontend reads here first and
only falls back to a fresh LLM call when no row exists yet.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ColumnDescriptionDraft(Base):
    __tablename__ = "column_description_drafts"
    __table_args__ = (
        UniqueConstraint("dataset_id", name="uq_column_description_drafts_dataset_id"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)  # coldescdraft_…
    dataset_id: Mapped[str] = mapped_column(ForeignKey("datasets.id"), index=True)
    study_session_id: Mapped[str] = mapped_column(
        ForeignKey("study_sessions.id"), index=True
    )
    # {column: note} — one drafted plain-language note per real column.
    descriptions: Mapped[dict] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
