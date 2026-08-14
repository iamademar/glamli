"""Confidence-probe endpoint (master §8 Stage 5, plan 10).

``POST /api/confidence-probes`` records the participant's trust-calibration response
(the confidence question) and chosen action (the action question). Recording one is the
artefact the Predict→Complete workflow gate reads (``_block_complete``).
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.user import User
from app.schemas.predictions import ConfidenceProbeRequest, ConfidenceProbeResponse
from app.services import authz, confidence_probe_service

router = APIRouter(prefix="/api/confidence-probes", tags=["predict"])


@router.post("", response_model=ConfidenceProbeResponse)
async def create_confidence_probe(
    body: ConfidenceProbeRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ConfidenceProbeResponse:
    await authz.require_owned_session(session, user, body.study_session_id)

    row = await confidence_probe_service.create_probe(
        session,
        study_session_id=body.study_session_id,
        confidence_rating=body.confidence_rating,
        prediction_id=body.prediction_id,
        action_choice=body.action_choice,
    )
    return ConfidenceProbeResponse(**confidence_probe_service.to_response(row))
