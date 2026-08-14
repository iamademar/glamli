"""Explore column narrative draft cache persistence
(see app/models/explore_column_narrative_draft.py).

Deterministic, NO LLM itself: stores whatever structured per-column narratives the
Explore column-narratives agent last drafted for a dataset. Mirrors
``column_description_draft_service`` — ``save`` upserts a single row per
``dataset_id`` in place rather than versioning. The difference is the payload: this
one keeps each column's narrative *structured*
(``{grounded, grounded_source, theorized}``) so the Explore modal can render the
grounded and theorized parts separately, whereas the shared
``column_description_drafts`` cache stays a flat ``{column: note}`` map that the
Domain stage also reads.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import ids
from app.models.dataset import Dataset
from app.models.explore_column_narrative_draft import ExploreColumnNarrativeDraft


async def get_latest(
    session: AsyncSession, dataset_id: str
) -> ExploreColumnNarrativeDraft | None:
    return await session.scalar(
        select(ExploreColumnNarrativeDraft).where(
            ExploreColumnNarrativeDraft.dataset_id == dataset_id
        )
    )


async def save(
    session: AsyncSession,
    *,
    dataset: Dataset,
    study_session_id: str,
    narratives: dict[str, dict],
) -> ExploreColumnNarrativeDraft:
    """Upsert the cached structured narratives for ``dataset`` — updates the
    existing row or inserts one; one row per dataset, never a new version."""
    existing = await get_latest(session, dataset.id)
    if existing is not None:
        existing.study_session_id = study_session_id
        existing.narratives = narratives
        row = existing
    else:
        row = ExploreColumnNarrativeDraft(
            id=ids.new_explore_column_narrative_draft_id(),
            dataset_id=dataset.id,
            study_session_id=study_session_id,
            narratives=narratives,
        )
        session.add(row)

    await session.commit()
    await session.refresh(row)
    return row


def to_response(row: ExploreColumnNarrativeDraft) -> dict[str, dict]:
    return dict(row.narratives or {})
