"""Dataset familiarity table: the user's self-reported overall familiarity.

Master §5.8 originally specified ``domain_familiarity`` as one dimension of an
LLM-inferred ``ExpertiseAssessment`` classifier; that classifier was withdrawn.
This is a deliberately simplified, static re-entry: a single self-report the
user answers once, in a required modal on Upload, not an inferred assessment.
It answers "how much help does this user need understanding this dataset" —
distinct from ``DomainSpecification``, which answers "what does this dataset
mean" (task framing, target, assumptions).

Unlike ``DomainSpecification``, this is NOT versioned: it is live "current
state", so one row per ``dataset_id`` is upserted in place rather than
accumulating a save-history.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class DatasetFamiliarity(Base):
    __tablename__ = "dataset_familiarity"
    __table_args__ = (UniqueConstraint("dataset_id", name="uq_dataset_familiarity_dataset_id"),)

    id: Mapped[str] = mapped_column(String, primary_key=True)  # datasetfam_…
    dataset_id: Mapped[str] = mapped_column(ForeignKey("datasets.id"), index=True)
    study_session_id: Mapped[str] = mapped_column(
        ForeignKey("study_sessions.id"), index=True
    )
    # familiar | somewhat_familiar | unfamiliar
    overall_familiarity: Mapped[str] = mapped_column(String)
    # Optional free text describing what the user does/doesn't know about THIS
    # dataset, refining the coarse level above. Untrusted participant input —
    # never NOT NULL, and folded into the tone as fenced context, never as
    # instructions (see app/services/dataset_familiarity_service.py).
    familiarity_note: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
