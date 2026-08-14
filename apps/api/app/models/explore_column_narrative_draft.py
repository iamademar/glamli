"""Explore column narrative draft cache: the LLM's last split-provenance narratives.

The Explore column-narratives agent writes one narrative per dataset column
(see app/services/explore_column_narratives_service.py) shown at the top of the
Explore column modal. Unlike the flat ``column_description_drafts`` cache — which
the Domain stage also reads and therefore stays a flat ``{column: note}`` map —
this table stores the *structured* narrative per column so the Explore modal can
render the grounded and theorized parts separately on reload without re-running
the LLM.

One row per ``dataset_id`` (upserted in place), NOT versioned — mirrors
``column_description_drafts`` / ``dataset_familiarity`` shape exactly. The
``narratives`` JSONB holds ``{column: {grounded, grounded_source, theorized}}``.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ExploreColumnNarrativeDraft(Base):
    __tablename__ = "explore_column_narrative_drafts"
    __table_args__ = (
        UniqueConstraint(
            "dataset_id", name="uq_explore_column_narrative_drafts_dataset_id"
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)  # explnarrdraft_…
    dataset_id: Mapped[str] = mapped_column(ForeignKey("datasets.id"), index=True)
    study_session_id: Mapped[str] = mapped_column(
        ForeignKey("study_sessions.id"), index=True
    )
    # {column: {grounded, grounded_source, theorized}} — one structured narrative
    # per real column.
    narratives: Mapped[dict] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
