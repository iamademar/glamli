"""Confidence-probe persistence (plan 10, master §8 Stage 5).

Deterministic, no LLM. Records the participant's trust-calibration response (the
confidence question) and chosen action (the action question) for the Predict stage.
Recording one is the artefact the Predict→Complete workflow gate reads
(``_block_complete`` needs ``confidence_recorded``), so :func:`has_recorded` mirrors
``model_run_service.has_completed_run`` — the gate's other half.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import ids
from app.models.prediction import ConfidenceProbe


async def create_probe(
    session: AsyncSession,
    *,
    study_session_id: str,
    confidence_rating: str,
    prediction_id: str | None = None,
    action_choice: str | None = None,
) -> ConfidenceProbe:
    """Persist one confidence probe for the session (the trust measure)."""
    row = ConfidenceProbe(
        id=ids.new_confidence_probe_id(),
        study_session_id=study_session_id,
        prediction_id=prediction_id,
        confidence_rating=confidence_rating,
        action_choice=action_choice,
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return row


async def has_recorded(session: AsyncSession, *, study_session_id: str) -> bool:
    """True if any confidence probe exists for this session (unlocks Predict→Complete)."""
    probe_id = await session.scalar(
        select(ConfidenceProbe.id).where(
            ConfidenceProbe.study_session_id == study_session_id
        )
    )
    return probe_id is not None


def to_response(row: ConfidenceProbe) -> dict:
    """Project a persisted probe into the ConfidenceProbeResponse field shape."""
    return {
        "id": row.id,
        "study_session_id": row.study_session_id,
        "prediction_id": row.prediction_id,
        "confidence_rating": row.confidence_rating,
        "action_choice": row.action_choice,
    }
