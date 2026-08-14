"""Column description draft cache persistence (see app/models/column_description_draft.py).

Deterministic, NO LLM itself: stores whatever per-column notes the column-
descriptions agent last drafted for a dataset. Like `dataset_familiarity_service`
and `task_framing_proposal_service`, `save` upserts a single row per `dataset_id`
in place rather than inserting a new version — the draft is a frozen, one-per-
dataset artifact, not an audited decision history.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import ids
from app.models.column_description_draft import ColumnDescriptionDraft
from app.models.dataset import Dataset


async def get_latest(
    session: AsyncSession, dataset_id: str
) -> ColumnDescriptionDraft | None:
    return await session.scalar(
        select(ColumnDescriptionDraft).where(
            ColumnDescriptionDraft.dataset_id == dataset_id
        )
    )


async def save(
    session: AsyncSession,
    *,
    dataset: Dataset,
    study_session_id: str,
    descriptions: dict[str, str],
) -> ColumnDescriptionDraft:
    """Upsert the cached draft for ``dataset`` with the agent's drafted
    ``descriptions`` — updates the existing row or inserts one; one row per
    dataset, never a new version."""
    existing = await get_latest(session, dataset.id)
    if existing is not None:
        existing.study_session_id = study_session_id
        existing.descriptions = descriptions
        row = existing
    else:
        row = ColumnDescriptionDraft(
            id=ids.new_column_description_draft_id(),
            dataset_id=dataset.id,
            study_session_id=study_session_id,
            descriptions=descriptions,
        )
        session.add(row)

    await session.commit()
    await session.refresh(row)
    return row


def to_response(row: ColumnDescriptionDraft) -> dict[str, str]:
    return dict(row.descriptions or {})
