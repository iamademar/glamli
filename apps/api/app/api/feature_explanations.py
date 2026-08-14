"""Feature explanations endpoint (plan 08 follow-up, master §8 Stage 3).

``POST /api/feature-explanations`` runs the read-only feature-explanations agent over a
real dataset and returns one drafted ML-treatment explanation per column, used to fill the
Setup stage's per-feature modal (grounded in the dataset's real values). One call per
dataset (the frontend fetches it once on Setup entry). Mirrors the column-descriptions
endpoint's validation and error mapping.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured
from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.user import User
from app.schemas.domain import (
    FeatureExplanationOut,
    FeatureExplanationsRequest,
    FeatureExplanationsResponse,
)
from app.services import (
    authz,
    feature_explanations_service,
    weka_mcp,
)

router = APIRouter(prefix="/api/feature-explanations", tags=["agents"])


@router.post("", response_model=FeatureExplanationsResponse)
async def create_feature_explanations(
    body: FeatureExplanationsRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> FeatureExplanationsResponse:
    study_session = await authz.require_owned_session(session, user, body.study_session_id)

    dataset = await authz.require_owned_dataset(session, user, body.dataset_id)
    if dataset.status != "ready":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"dataset is not ready (status: {dataset.status})",
        )

    try:
        explanations = await feature_explanations_service.generate_explanations(
            session,
            dataset=dataset,
            study_session_id=body.study_session_id,
            task_attempt_id=body.task_attempt_id,
            participant_code=study_session.participant_code,
            stage=body.stage or "setup",
        )
    except LLMNotConfigured as exc:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="assistant model not configured"
        ) from exc
    except weka_mcp.WekaMcpError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    except feature_explanations_service.FeatureExplanationsError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"the assistant could not explain these features: {exc}",
        ) from exc

    return FeatureExplanationsResponse(
        explanations={
            name: FeatureExplanationOut(
                treatment_label=e.treatment_label,
                explanation=e.explanation,
                example=e.example,
            )
            for name, e in explanations.items()
        }
    )
