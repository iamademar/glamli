"""Domain specification table: the user-confirmed problem framing (master §12, plan 07).

A ``DomainSpecification`` row is the participant's confirmed answer to "what kind of
question am I asking?" — task type, target column, excluded identifiers, per-column
descriptions/roles, assumptions, and the false-positive/negative cost framing. The
Task Framing agent only *proposes*; what is persisted here is what the user confirmed.

Versioned like ``DatasetVersion``: every save inserts a new immutable row
(``version`` 1, 2, …) so an edit history can be reconstructed (master §8 Stage 2).
"Latest" is ``max(version)`` for a ``dataset_id``.

Shape: the fields the workflow gate reads (``task_type``, ``target_column``) and the
version are plain scalar columns so the gate needs no JSON extraction; the variable
list-shaped fields are stored as JSONB (the same split ``Dataset`` uses for its raw
WEKA payloads).
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class DomainSpecification(Base):
    __tablename__ = "domain_specifications"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # domainspec_…_vN
    dataset_id: Mapped[str] = mapped_column(ForeignKey("datasets.id"), index=True)
    study_session_id: Mapped[str] = mapped_column(
        ForeignKey("study_sessions.id"), index=True
    )
    version: Mapped[int] = mapped_column(Integer, default=1)
    # Scalar fields the workflow gate (_block_setup) reads directly.
    task_type: Mapped[str | None] = mapped_column(String, nullable=True)
    target_column: Mapped[str | None] = mapped_column(String, nullable=True)
    business_goal: Mapped[str | None] = mapped_column(String, nullable=True)
    success_priority: Mapped[str | None] = mapped_column(String, nullable=True)
    costly_false_positive: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    costly_false_negative: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # Variable list-shaped fields, stored as-is:
    #   columns -> [{name, description, role, typeOverride}]
    excluded_columns: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    # [{column, reason}] — one entry per excluded_columns entry (why it was excluded),
    # or None/[] for rows saved before this field existed.
    excluded_reasons: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    possible_leakage_columns: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    # [{column, reason}] — one entry per possible_leakage_columns entry, or None/[]
    # for rows saved before this field existed.
    possible_leakage_reasons: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    assumptions: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    columns: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
